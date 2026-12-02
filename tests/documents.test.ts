import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collabAddress, createDocumentItem, docTicket, loadDocumentTree, readDocument, saveDocument } from '../src/documents.ts';
import { AuthError } from '../src/auth.ts';
import { canDeleteDocumentEntry, changeDocumentEntry, directoryEntries, folderPath } from '../src/documentFiles.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'space', slug: 'demo', name: '工作区' };
const row = { id: 'doc', workspace_id: 'space', folder_id: 'folder', title: '记录', revision: 3, content: 'old' };
function scope(request: WorkspaceConnection['request']) { return { workspace, connection: { request } as WorkspaceConnection }; }

test('moves and renames only the selected current revision in the same workspace', async () => {
  const folders = [{ id: 'folder', title: 'Parent', parent_id: null, workspace_id: workspace.id }];
  let current = { ...row, folder_id: null as string | null };
  const writes: unknown[] = [];
  const api = scope(async (path, method, slug, body) => {
    assert.equal(slug, workspace.slug);
    if (path.endsWith('/members')) return [{ workspace_id: workspace.id, user_id: 'me', role: 'member' }];
    if (method === 'GET') return { folders, docs: [current] };
    writes.push([path, method, body]);
    if (method === 'PATCH') current = { ...current, title: 'Updated', revision: 4 };
    else current = { ...current, folder_id: 'folder' };
    return current;
  });
  const [folder, doc] = directoryEntries(await loadDocumentTree(api));
  await assert.rejects(changeDocumentEntry(api, 'me', folder, { kind: 'move', parent: 'folder' }, () => true), { kind: 'conflict' });
  await changeDocumentEntry(api, 'me', doc, { kind: 'rename', title: 'Updated' }, () => true);
  await assert.rejects(changeDocumentEntry(api, 'me', doc, { kind: 'delete' }, () => true), { kind: 'conflict' });
  const tree = await loadDocumentTree(api);
  assert.deepEqual(folderPath(tree, 'folder').map(item => item.title), ['Parent']);
  await changeDocumentEntry(api, 'me', directoryEntries(tree)[1], { kind: 'move', parent: 'folder' }, () => true);
  assert.deepEqual(writes, [
    ['/api/docs/doc', 'PATCH', { title: 'Updated', base_revision: 3 }],
    ['/api/docs/doc/move', 'POST', { folder_id: 'folder' }],
  ]);
});

test('requires current human or agent ownership, an empty folder, and a successful scoped readback for deletion', async () => {
  const folder = { id: 'folder', title: 'Parent', parent_id: null, workspace_id: workspace.id, created_by_type: 'member', created_by_id: 'me' };
  let docs = [{ ...row, created_by_type: 'agent', created_by_id: 'agent' }];
  let role = 'member';
  let owner = 'other';
  let deletes = 0;
  const api = scope(async (path, method) => {
    if (path.endsWith('/members')) return [{ workspace_id: workspace.id, user_id: 'me', role }];
    if (path === '/api/agents/agent') return { id: 'agent', workspace_id: workspace.id, owner_id: owner };
    if (method === 'DELETE' && path === '/api/docs/doc') {
      deletes += 1; docs = []; throw new AuthError('network');
    }
    if (path === '/api/docs') return { folders: [folder], docs };
    throw new Error(path);
  });
  const [directory, doc] = directoryEntries(await loadDocumentTree(api));
  await assert.rejects(changeDocumentEntry(api, 'me', directory, { kind: 'delete' }, () => true), { kind: 'conflict' });
  assert.equal(await canDeleteDocumentEntry(api, 'me', 'admin', doc), true);
  await assert.rejects(changeDocumentEntry(api, 'me', doc, { kind: 'delete' }, () => true), { kind: 'forbidden' });
  owner = 'me';
  role = 'guest';
  await assert.rejects(changeDocumentEntry(api, 'me', doc, { kind: 'delete' }, () => true), { kind: 'forbidden' });
  role = 'member';
  await assert.rejects(changeDocumentEntry(api, 'me', doc, { kind: 'delete' }, () => false), { kind: 'request' });
  await changeDocumentEntry(api, 'me', doc, { kind: 'delete' }, () => true);
  assert.equal(deletes, 1);
});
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
