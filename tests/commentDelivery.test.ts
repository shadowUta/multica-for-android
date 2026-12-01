import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readCommentDraft, saveCommentDraft } from '../src/commentJournal.ts';
import { AuthError, makeApi } from '../src/auth.ts';
import { ChangedCommentPreview, previewLocalComment, readCommentAttempts, recoverComment, sendComment, type CommentDelivery } from '../src/commentDelivery.ts';

const origin = 'https://127.0.0.1:19483';
const workspaceId = '12345678-0000-4000-8000-000000000001';
const key = '12345678-0000-4000-8000-000000000002';
const nextKey = '12345678-0000-4000-8000-000000000003';
const draft = { content: '  Keep this exact reply.', parentId: 'parent' };
const notFound = new AuthError('missing', { status: 404, body: { error: 'no comment has been posted with this Idempotency-Key' } });

function fixture() {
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

test('ordinary authorized origins accept scoped comment writes and receipt lookups with a valid key', async () => {
  const { scope, calls } = fixture();
  const requests: string[] = [];
  const api = makeApi(async (url, options) => {
    assert.equal(options.headers['Idempotency-Key'], key);
    requests.push(url);
    return { status: options.method === 'POST' ? 201 : 200, ok: true, text: async () => '{}' };
  }, 'test');
  for (const host of [origin, 'https://workspace.example.test']) {
    await api.workspaceRequest(host, 'token', '/api/issues/issue/comments', 'POST', 'space', { content: 'comment' }, undefined, key);
    await api.workspaceRequest(host, 'token', '/api/issues/issue/comments/idempotent?parent_id=parent', 'GET', 'space', undefined, undefined, key);
  }
  const trigger = '/api/autopilots/' + key;
  for (const path of [trigger + '/trigger', trigger + '/deliveries/' + nextKey + '/replay']) {
    await api.workspaceRequest(origin, 'token', path, 'POST', 'space', {}, undefined, key);
    await assert.rejects(api.workspaceRequest(origin, 'token', path, 'POST', 'space', {}), { kind: 'forbidden' });
  }
  for (const [route, token, slug, header] of [
    ['/api/issues/issue/comments', '', 'space', key], ['/api/issues/issue/comments', 'token', '', key],
    ['/api/issues/issue/comments', 'token', 'space', '-'.repeat(36)], ['/api/issues', 'token', 'space', key],
    [trigger + '/deliveries/not-a-uuid/replay', 'token', 'space', key],
  ]) await assert.rejects(api.workspaceRequest(origin, token, route, 'POST', slug, {}, undefined, header), { kind: 'forbidden' });
  assert.equal(requests.length, 6);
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

test('a workspace receipt arriving during role loss cannot clear the journal or a newer draft', async () => {
  const { scope, setRole, setReceipt, calls } = fixture();
  scope.origin = 'https://team.example.test';
  await saveCommentDraft(scope, { ...draft, version: nextKey });
  setReceipt('absent');
  await sendComment(scope, draft, () => key, prepare, current, { revision: 1, draftVersion: nextKey });
  setReceipt('present');
  const checkIssue = async () => {
    const receipt = calls.find((call) => typeof call[4] === 'function' && call[5] === key);
    if (receipt) setRole('guest');
  };
  await assert.rejects(recoverComment(scope, key, checkIssue, current), { kind: 'forbidden' });
  assert.equal((await readCommentAttempts(scope))[0]?.key, key);
  const edit = { ...draft, version: '12345678-0000-4000-8000-000000000034' };
  await saveCommentDraft(scope, edit);
  setRole('member');
  const recovered = await recoverComment(scope, key, prepare, current);
  assert.equal(recovered?.id, 'comment');
  await recovered?.acknowledge();
  assert.deepEqual(await readCommentDraft(scope, draft.parentId), edit);
  assert.deepEqual(await readCommentAttempts(scope), []);
  assert.equal(calls.filter((call) => call[1] === 'POST').length, 1);
});

test('an upstream parent rejection retires only this first attempt while preserving the reply draft', async () => {
  const { scope, setReceipt } = fixture();
  scope.origin = 'https://team.example.test';
  const editor = { ...draft, version: nextKey };
  await saveCommentDraft(scope, editor);
  setReceipt('absent');
  scope.submit = async () => { throw new AuthError('request', { status: 400, body: { error: 'invalid parent comment' } }); };
  await assert.rejects(sendComment(scope, draft, () => key, prepare, current, { revision: 5, draftVersion: nextKey }), { kind: 'request' });
  assert.deepEqual(await readCommentDraft(scope, draft.parentId), editor);
  assert.deepEqual(await readCommentAttempts(scope), []);
});

test('local plans bind the draft and reconcile an interrupted confirmation by operation alone', async () => {
  process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
  const { scope } = fixture();
  const workspace = '93000000-0000-4000-8000-000000000001';
  const issue = '93000000-0000-4000-8000-000000000002';
  const local: CommentDelivery = { ...scope, origin: 'https://127.0.0.1:19893', issueId: issue,
    workspace: { ...scope.workspace, id: workspace }, submit: undefined };
  const calls: { method: string; path: string; body?: object }[] = [];
  let revoked = false;
  let lost = true;
  const saved = { ...draft, kind: 'comment', actor: local.userId, parent: draft.parentId,
    id: 'saved', workspace, issue, revision: 8, operation: key };
  local.connection = { ...scope.connection, request: async (path, method = 'GET', _slug, body) => {
    calls.push({ method, path, body });
    if (path.endsWith('/members')) return [{ user_id: local.userId, role: 'member', workspace_id: workspace }];
    if (path.endsWith('/preview')) return { operation: key, preview: { draft: body, workspace, issue, revision: 7, queue: [] } };
    assert.equal(body, undefined);
    if (revoked) throw new AuthError('forbidden', { status: 403, body: { error: 'member_required' } });
    if (lost) throw new AuthError('network');
    return saved;
  } };
  const operation = await previewLocalComment(local, draft, 7);
  const confirm = () => sendComment(local, draft, () => { throw Error('Unexpected client-generated key'); },
    prepare, current, { operation, revision: 7 });
  revoked = true;
  await assert.rejects(confirm(), { kind: 'forbidden' });
  assert.equal((await readCommentAttempts(local))[0].key, operation);
  assert.equal((await readCommentAttempts(local))[0].denied, true);
  revoked = false;
  await assert.rejects(recoverComment(local, operation, prepare, current, 'confirm'), { kind: 'network' });
  assert.equal((await readCommentAttempts(local))[0].denied, undefined);
  await assert.rejects(previewLocalComment(local, draft, 7), { kind: 'conflict' });
  assert.equal((await readCommentAttempts(local))[0].key, operation);
  lost = false;
  const recovered = await recoverComment({ ...local }, operation, prepare, current);
  assert.equal(recovered?.id, 'saved');
  const repeated = await recoverComment(local, operation, prepare, current, 'confirm');
  assert.equal(repeated?.id, recovered?.id);
  await repeated?.acknowledge();
  assert.deepEqual(await readCommentAttempts(local), []);
  assert.deepEqual(calls.filter(({ body }) => body).map(({ body }) => body),
    [{ kind: 'comment', content: draft.content, parent: draft.parentId }]);
  assert.deepEqual(calls.filter(({ path }) => !path.endsWith('/members')).slice(1).map(({ method, path }) =>
    [method, path.split('/').slice(-2).join('/')]),
    [['POST', 'confirm/' + key], ['POST', 'confirm/' + key], ['GET', 'receipt/' + key], ['POST', 'confirm/' + key]]);
});

test('only the opted-in loopback comment contract accepts local preview, confirm and receipt', async () => {
  const origin = 'https://127.0.0.1:19893';
  const path = '/v1/workspaces/93000000-0000-4000-8000-000000000001/issues/93000000-0000-4000-8000-000000000002';
  const sent: string[] = [];
  const api = makeApi(async (url) => { sent.push(url); return { status: 200, ok: true, text: async () => '{}' }; }, 'test');
  const post = (origin: string, route: string, body?: object) => api.workspaceRequest(origin, 'token', route, 'POST', 'lab', body);
  delete process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS;
  await assert.rejects(post(origin, path + '/confirm/' + key), { kind: 'forbidden' });
  process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
  for (const target of ['https://api.multica.ai', 'https://127.0.0.1:19483']) {
    await assert.rejects(post(target, path + '/confirm/' + key), { kind: 'forbidden' });
  }
  await assert.rejects(post(origin, path.replace('000000000002', '000000000003') + '/confirm/' + key), { kind: 'forbidden' });
  await assert.rejects(post(origin, path + '/confirm/' + key, { content: 'resent' }), { kind: 'forbidden' });
  await assert.rejects(post(origin, path + '/preview', { kind: 'transition', target: 'done' }), { kind: 'forbidden' });
  await post(origin, path + '/preview', { kind: 'comment', content: 'root', parent: null });
  await post(origin, path + '/confirm/' + key);
  await api.workspaceRequest(origin, 'token', path + '/receipt/' + key, 'GET', 'lab');
  assert.equal(sent.length, 3);
  delete process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS;
});

test('0.4.39 pending records restore per parent and old receipts cannot clear a newer edit with identical text', async () => {
  process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
  const { scope } = fixture();
  const local = { ...scope, origin: 'https://127.0.0.1:19893', issueId: '93000000-0000-4000-8000-000000000002',
    workspace: { ...scope.workspace, id: '93000000-0000-4000-8000-000000000001' } };
  const root = { content: '  root\n  ', parentId: null, key, scope: local.key, previewRevision: 1 };
  const reply = { ...draft, key: nextKey, scope: local.key, previewRevision: 1 };
  await local.storage.write(JSON.stringify([root, reply]));
  assert.equal((await readCommentDraft(local, null))?.content, root.content);
  assert.equal((await readCommentDraft(local, reply.parentId))?.content, reply.content);
  local.connection = { ...local.connection, request: async (path) => path.endsWith('/members')
    ? [{ user_id: local.userId, role: 'member', workspace_id: local.workspace.id }]
    : { operation: key, actor: local.userId, issue: local.issueId, workspace: local.workspace.id, revision: 2,
      kind: 'comment', id: 'sent', parent: null, content: root.content } };
  const sent = await recoverComment(local, key, prepare, current);
  assert.ok(sent);
  const edited = { content: root.content, parentId: null, version: '12345678-0000-4000-8000-000000000009' };
  await Promise.all([saveCommentDraft(local, { ...edited, content: 'intermediate' }), saveCommentDraft(local, edited),
    sent.acknowledge()]);
  assert.deepEqual(await readCommentDraft(local, null), edited);
  assert.equal((await readCommentDraft(local, reply.parentId))?.content, reply.content);
  assert.deepEqual((await readCommentAttempts(local)).map((entry) => entry.key), [nextKey]);
  await assert.rejects(readCommentDraft({ ...local, key: 'different account storage scope' }, null), { kind: 'storage' });
  for (const wrong of [{ origin: 'https://api.multica.ai' }, { workspace: scope.workspace }, { issueId: 'other' }]) {
    await assert.rejects(readCommentDraft({ ...local, ...wrong }, null), { kind: 'storage' });
  }
});

for (const parentId of [null, 'parent']) {
  test(`only an exact changed-preview reconfirmation retires the original ${parentId ? 'reply' : 'comment'}`, async () => {
    process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
    const { scope } = fixture();
    const local = { ...scope, origin: 'https://127.0.0.1:19893', issueId: '93000000-0000-4000-8000-000000000002',
      workspace: { ...scope.workspace, id: '93000000-0000-4000-8000-000000000001' } };
    const original = { ...draft, parentId, key, scope: local.key, previewRevision: 1 };
    const other = { ...original, key: nextKey, parentId: parentId ? null : 'parent' };
    await local.storage.write(JSON.stringify([original, other]));
    const newer = { parentId, content: '  Independently edited text  ', version: '12345678-0000-4000-8000-000000000009' };
    await saveCommentDraft(local, newer);
    const changed = new AuthError('conflict', { status: 409, body: { error: 'preview_changed' } });
    let response = changed;
    local.connection = { ...scope.connection, request: async (path) => {
      if (path.endsWith('/members')) return [{ user_id: local.userId, role: 'member', workspace_id: local.workspace.id }];
      throw response;
    } };
    const reconfirm = () => recoverComment(local, key, prepare, current, 'confirm');
    await assert.rejects(recoverComment(local, key, prepare, current), (error) => error === changed);
    for (const failure of [new AuthError('conflict', { status: 409, body: { error: 'unknown_conflict' } }),
      new AuthError('missing', { status: 404, body: { error: 'no_receipt' } }),
      new AuthError('forbidden', { status: 403, body: { error: 'preview_changed' } }), new AuthError('network')]) {
      response = failure;
      await assert.rejects(reconfirm(), (error) => error === failure);
      assert.deepEqual(await readCommentAttempts(local), [original, other]);
    }
    response = changed;
    await assert.rejects(reconfirm(), ChangedCommentPreview);
    assert.deepEqual(await readCommentAttempts(local), [other]);
    assert.deepEqual(await readCommentDraft(local, parentId), newer);
  });
}
