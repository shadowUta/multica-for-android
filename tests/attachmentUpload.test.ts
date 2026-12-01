import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeApi, type AttachmentUploadTransport } from '../src/auth.ts';

test('upload uses the authenticated HTTPS workspace and requires file metadata for the actor and target', async () => {
  const before = process.env.EXPO_PUBLIC_LOCAL_ATTACHMENTS;
  delete process.env.EXPO_PUBLIC_LOCAL_ATTACHMENTS;
  try {
    const origin = 'https://workspace.example.invalid';
    const workspace = { id: '93000000-0000-4000-8000-000000000001', slug: 'lab' };
    const target = { kind: 'issue' as const, id: '93000000-0000-4000-8000-000000000002' };
    const file = { id: 'private-copy', name: '方案.txt', mime: 'text/plain', size: 72 };
    const meta = { id: '93000000-0000-4000-8000-000000000005', filename: file.name, content_type: file.mime,
      size_bytes: file.size, workspace_id: workspace.id, issue_id: target.id, uploader_id: 'alice', uploader_type: 'member' };
    let response: { status: number; body: unknown } = { status: 200, body: meta };
    let count = 0;
    const upload: AttachmentUploadTransport = async (url, options) => {
      count++;
      assert.equal(url, origin + '/api/upload-file');
      assert.deepEqual(options.target, { issueId: target.id });
      assert.equal(options.headers['X-Workspace-Slug'], workspace.slug);
      assert.equal(options.headers.Authorization, 'Bearer fixture');
      return response;
    };
    const api = makeApi(async () => { throw new Error('unexpected HTTP transport'); }, '0.4.43', undefined, upload);
    const send = (address = origin, fileSize = file.size) => api.uploadAttachment(address, 'fixture', workspace, 'alice',
      target, { ...file, size: fileSize }, new AbortController().signal);
    await assert.rejects(send('http://example.test'), { kind: 'address' });
    await assert.rejects(api.uploadAttachment(origin, 'fixture', workspace, 'alice',
      { kind: 'issue', id: '../other' }, file, new AbortController().signal), { kind: 'forbidden' });
    await assert.rejects(send(origin, 100 * 1024 * 1024 + 1), { kind: 'request' });
    assert.equal(count, 0);
    assert.deepEqual(await send(), { id: meta.id, name: file.name, size: file.size, mime: file.mime });
    for (const invalid of [{ uploader_id: 'bob' }, { issue_id: 'other' }, { chat_session_id: 'another-target' },
      { size_bytes: 73 }, { filename: 'wrong' }]) {
      response = { status: 200, body: { ...meta, ...invalid } };
      await assert.rejects(send(), { kind: 'protocol' });
    }
    response = { status: 307, body: {} };
    await assert.rejects(send(), { kind: 'redirect' });
    assert.equal(count, 7);
  } finally {
    if (before === undefined) delete process.env.EXPO_PUBLIC_LOCAL_ATTACHMENTS;
    else process.env.EXPO_PUBLIC_LOCAL_ATTACHMENTS = before;
  }
});
