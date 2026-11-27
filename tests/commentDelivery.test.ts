import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi } from '../src/auth.ts';
import { readCommentAttempts, recoverComment, sendComment, type CommentDelivery } from '../src/commentDelivery.ts';

const origin = 'https://127.0.0.1:19483';
const workspaceId = '12345678-0000-4000-8000-000000000001';
const key = '12345678-0000-4000-8000-000000000002';
const nextKey = '12345678-0000-4000-8000-000000000003';
const draft = { content: '  Keep this exact reply.', parentId: 'parent' };
const notFound = new AuthError('missing', { status: 404, body: { error: 'no comment has been posted with this Idempotency-Key' } });

function fixture() {
  process.env.EXPO_PUBLIC_AETHERA35_COMMENT_ORIGIN = origin;
  process.env.EXPO_PUBLIC_AETHERA35_COMMENT_WORKSPACE = workspaceId;
  let data: string | null = null;
  let role = 'member';
  let receiptMode = 'present';
  const calls: unknown[][] = [];
  const receipt = {
    id: 'comment', issue_id: 'issue', author_id: 'viewer', author_type: 'member',
    type: 'comment', parent_id: draft.parentId, content: draft.content,
  };
  const request: CommentDelivery['connection']['request'] = async (...args) => {
    calls.push(args);
    const [path, method, , , headers] = args;
    if (path.endsWith('/members')) return [{ user_id: 'viewer', role, workspace_id: workspaceId }];
    if (method === 'POST') throw new AuthError('network');
    if (receiptMode === 'generic') throw new AuthError('missing', { status: 404, body: { error: 'route not found' } });
    if (receiptMode === 'absent' || args[5] !== key || data === null || data === 'null') throw notFound;
    if (receiptMode === 'forbidden') throw new AuthError('forbidden');
    headers?.(new Headers({ 'Idempotent-Replayed': 'true' }));
    return receiptMode === 'different' ? { ...receipt, parent_id: 'other' } : receipt;
  };
  const scope: CommentDelivery = {
    origin, key: 'scoped-journal', workspace: { id: workspaceId, slug: 'isolated', name: 'Isolated' },
    issueId: 'issue', userId: 'viewer', issueProjectId: 'project',
    storage: { read: async () => data, write: async (value) => { data = value; } },
    submit: (item, id) => request('/api/issues/issue/comments', 'POST', 'isolated',
      { content: item.content, parent_id: item.parentId }, undefined, id),
    connection: { request, downloadAttachment: async () => new Uint8Array(),
      downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: () => {} },
  };
  return { calls, scope, setRole: (value: string) => { role = value; },
    setReceipt: (value: string) => { receiptMode = value; } };
}

const prepare = async () => {};
const current = () => true;

test('a logical send journals the exact target and performs one write across concurrent confirms', async () => {
  const { calls, scope } = fixture();
  const first = sendComment(scope, draft, () => key, prepare, current);
  await assert.rejects(sendComment(scope, draft, () => key, prepare, current), { kind: 'conflict' });
  assert.deepEqual(await first, { kind: 'pending' });
  const journal = await readCommentAttempts(scope);
  assert.deepEqual(journal, [{ ...draft, scope: scope.key, key }]);
  assert.deepEqual(await sendComment(scope, draft, () => key, prepare, current), { kind: 'pending' });
  assert.deepEqual(calls, [
    ['/api/issues/issue/comments/idempotent?parent_id=parent', 'GET', 'isolated', undefined, undefined, key],
    ['/api/issues/issue/comments', 'POST', 'isolated', { content: draft.content, parent_id: 'parent' }, undefined, key],
  ]);
  const outcome = await recoverComment({ ...scope, submit: undefined }, key, prepare, current);
  assert.equal(outcome?.id, 'comment');
  await outcome?.acknowledge();
  assert.deepEqual(await readCommentAttempts(scope), []);
  assert.equal(calls.filter((call) => call[1] === 'POST').length, 1);
});

test('revocation, unavailable or mismatched receipts, and scope changes keep the journal without resending', async () => {
  const { calls, scope, setRole, setReceipt } = fixture();
  await sendComment(scope, draft, () => key, prepare, current);
  setRole('guest');
  await assert.rejects(recoverComment(scope, key, prepare, current), { kind: 'forbidden' });
  assert.equal(calls.length, 3);
  setRole('member');
  for (const [mode, kind] of [['absent', 'missing'], ['forbidden', 'forbidden'], ['different', 'protocol']]) {
    setReceipt(mode);
    await assert.rejects(recoverComment(scope, key, prepare, current), { kind });
    assert.equal((await readCommentAttempts(scope))[0]?.key, key);
  }
  await assert.rejects(recoverComment({ ...scope, key: 'another-account-or-project' }, key, prepare, current), { kind: 'storage' });
  assert.equal(calls.filter((call) => call[1] === 'POST').length, 1);
});

test('a generic 404 does not enable writes and loss of foreground during persistence cancels the write', async () => {
  const { calls, scope, setReceipt } = fixture();
  setReceipt('generic');
  await assert.rejects(sendComment(scope, draft, () => key, prepare, current), { kind: 'missing' });
  assert.deepEqual(await readCommentAttempts(scope), []);
  setReceipt('absent');
  let active = true;
  const storage = { ...scope.storage, async write(value: string) {
    await scope.storage.write(value);
    if (value !== 'null') active = false;
  } };
  await assert.rejects(sendComment({ ...scope, storage }, draft, () => key, prepare, () => active), { kind: 'sessionChange' });
  assert.deepEqual(await readCommentAttempts(scope), []);
  assert.equal(calls.filter((call) => call[1] === 'POST').length, 0);
});

test('transport refuses writes for the bound OSS and Cloud without a commit-time policy', async () => {
  const { scope, calls } = fixture();
  const api = makeApi(async () => { throw new Error('No request allowed'); }, '0.4.23');
  await assert.rejects(api.workspaceRequest(origin, 'token', '/api/issues/issue/comments',
    'POST', 'test', { content: 'comment' }, undefined, key), { kind: 'forbidden' });
  await assert.rejects(api.workspaceRequest('https://api.multica.ai', 'token', '/api/issues/issue/comments',
    'POST', 'test', { content: 'comment' }, undefined, key), { kind: 'forbidden' });
  await assert.rejects(api.workspaceRequest('https://api.multica.ai', 'token', '/api/issues/issue/comments/idempotent',
    'GET', 'test', undefined, undefined, key), { kind: 'forbidden' });
  await assert.rejects(sendComment({ ...scope, workspace: { ...scope.workspace, id: 'other' } },
    draft, () => key, prepare, current), { kind: 'forbidden' });
  await assert.rejects(sendComment({ ...scope, submit: undefined }, draft, () => key, prepare, current), { kind: 'forbidden' });
  assert.deepEqual(calls, []);
});

test('a distinct send preserves an expired legacy attempt and acknowledges only the new success', async () => {
  const { calls, scope, setReceipt } = fixture();
  const old = { ...draft, scope: scope.key, key };
  await scope.storage.write(JSON.stringify(old));
  setReceipt('absent');
  await assert.rejects(recoverComment(scope, key, prepare, current), { kind: 'missing' });
  assert.deepEqual(await sendComment(scope, draft, () => nextKey, prepare, current), { kind: 'pending' });

  const next = { content: 'A different comment.', parentId: null };
  const server = { ...scope, submit: async () => ({
    id: 'new-comment', issue_id: 'issue', author_id: 'viewer', author_type: 'member',
    type: 'comment', content: next.content, parent_id: null,
  }) };
  const outcome = await sendComment(server, next, () => nextKey, prepare, current);
  assert.equal(outcome.kind, 'sent');
  assert.deepEqual(await readCommentAttempts(scope), [old, { ...next, key: nextKey, scope: scope.key }]);
  if (outcome.kind === 'sent') await outcome.acknowledge();
  assert.deepEqual(await readCommentAttempts(scope), [old]);
  assert.deepEqual(calls.filter((call) => call[0] === '/api/issues/issue/comments/idempotent'),
    [['/api/issues/issue/comments/idempotent', 'GET', 'isolated', undefined, undefined, nextKey]]);
});
