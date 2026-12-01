import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collabAddress, createDocumentItem, docTicket, loadDocumentTree, readDocument, saveDocument } from '../src/documents.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'space', slug: 'demo', name: '工作区' };
const row = { id: 'doc', workspace_id: 'space', folder_id: 'folder', title: '记录', revision: 3, content: 'old' };
function scope(request: WorkspaceConnection['request']) { return { workspace, connection: { request } as WorkspaceConnection }; }
test('scopes the full document tree and rejects cyclic or missing parents', async () => {
  const folder = { workspace_id: 'space', id: 'folder', parent_id: null as string | null, title: '目录' };
  const api = scope(async (path, method, slug) => {
    assert.deepEqual([path, method, slug], ['/api/docs', 'GET', 'demo']); return { folders: [folder], docs: [row] };
  });
  assert.equal((await loadDocumentTree(api)).docs[0].folder, 'folder');
  folder.parent_id = 'folder'; await assert.rejects(loadDocumentTree(api), { kind: 'protocol' });
  folder.parent_id = 'other'; await assert.rejects(loadDocumentTree(api), { kind: 'protocol' });
  folder.parent_id = null; folder.workspace_id = 'outside'; await assert.rejects(loadDocumentTree(api));
});
test('flush reads, revision-based patch and create verify scope and preserve merged remote text', async () => {
  const calls: unknown[] = [];
  const api = scope(async (path, method, slug, body) => {
    calls.push([path, method, slug, body]);
    if (method === 'GET') return row;
    if (method === 'PATCH') return { ...row, revision: 5, merged: true, content: 'remote\nnew' };
    return row;
  });
  const doc = await readDocument(api, 'doc');
  assert.equal((await saveDocument(api, doc, { title: doc.title, content: 'new' })).content, 'remote\nnew');
  assert.equal(await createDocumentItem(api, 'doc', '记录', 'folder'), 'doc');
  assert.deepEqual(calls, [
    ['/api/docs/doc?flush=true', 'GET', 'demo', undefined], ['/api/docs/doc', 'PATCH', 'demo', { base_revision: 3, content: 'new' }],
    ['/api/docs', 'POST', 'demo', { title: '记录', folder_id: 'folder' }],
  ]);
  await assert.rejects(readDocument(scope(async () => ({ ...row, id: 'other' })), 'doc'));
});
test('requires a same-origin WSS URL and fresh document-bound collaboration ticket', async () => {
  assert.equal(collabAddress('https://example.test:123'), 'wss://example.test:123/collab');
  assert.throws(() => collabAddress('https://example.test@other.test'));
  const ticket = { enabled: true, token: 'short', document: 'doc:doc', expires_at: new Date(Date.now() + 300_000).toISOString() };
  const api = scope(async (path, method, slug) => {
    assert.deepEqual([path, method, slug], ['/api/docs/doc/collab-ticket', 'POST', 'demo']); return ticket;
  });
  assert.equal((await docTicket(api, 'doc'))?.token, 'short');
  ticket.document = 'doc:other'; await assert.rejects(docTicket(api, 'doc'));
  ticket.document = 'doc:doc'; ticket.expires_at = new Date(0).toISOString(); await assert.rejects(docTicket(api, 'doc'));
});
