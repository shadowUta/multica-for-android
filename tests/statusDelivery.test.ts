import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi } from '../src/auth.ts';
import { localCommentPath, localStatusPath } from '../src/commentDeployment.ts';
import {
  confirmLocalStatus, previewLocalStatus, readPendingStatus, recoverLocalStatus, type StatusDelivery,
} from '../src/statusDelivery.ts';

const lab = 'https://127.0.0.1:19893';
const workspace = { id: '93000000-0000-4000-8000-000000000001', slug: 'lab', name: 'Lab' };
const issue = { id: '93000000-0000-4000-8000-000000000002', status: 'todo', revision: 8 };
const operation = '95000000-0000-4000-8000-000000000001';
const current = () => true;
const snapshot = { issue: issue.id, workspace: workspace.id, revision: 8, from: 'todo',
  workflow_version: 2, handler: 'review-agent', queue: ['review-agent'], draft: { kind: 'transition', target: 'review' } };
const receipt = { issue: issue.id, workspace: workspace.id, revision: 9, from: 'todo', workflow_version: 2,
  actor: 'alice', kind: 'transition', operation, status: 'review', handler: 'review-agent', queue: ['review-agent'] };

function fixture() {
  process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS = '1';
  const state = { stored: null as string | null, role: 'member', preview: snapshot,
    confirm: async (): Promise<unknown> => receipt, receipt: async (): Promise<unknown> => receipt };
  const calls: { path: string; method: string | undefined; body: object | undefined }[] = [];
  const request: StatusDelivery['connection']['request'] = async (path, method, slug, body) => {
    assert.equal(slug, workspace.slug);
    calls.push({ path, method, body });
    if (path.endsWith('/members')) return [{ workspace_id: workspace.id, user_id: 'alice', role: state.role }];
    if (path === localStatusPath + '/preview') return { operation, preview: state.preview };
    if (path === localStatusPath + '/confirm/' + operation) return state.confirm();
    if (path === localStatusPath + '/receipt/' + operation) return state.receipt();
    assert.fail(path);
  };
  const scope: StatusDelivery = { origin: lab, workspace, issueId: issue.id, userId: 'alice', key: 'status-key',
    storage: { read: async () => state.stored, write: async (value) => { state.stored = value; } },
    connection: { request, downloadAttachment: async () => new Uint8Array(),
      downloadAttachmentFile: async () => { throw Error('unexpected download'); }, authenticateSocket: () => {} } };
  return { scope, state, calls };
}

test('a transition shows the bound edge, journals first and confirms once without a body', async () => {
  const { scope, state, calls } = fixture();
  const plan = await previewLocalStatus(scope, issue, 'review');
  assert.equal(plan.workflowVersion, 2);
  assert.deepEqual([plan.from, plan.target, plan.revision, plan.handler, plan.queue], ['todo', 'review', 8, 'review-agent', ['review-agent']]);
  state.confirm = async () => {
    assert.deepEqual(await readPendingStatus(scope), plan);
    return receipt;
  };
  const send = confirmLocalStatus(scope, plan, current);
  await assert.rejects(confirmLocalStatus(scope, plan, current), { kind: 'conflict' });
  assert.deepEqual(await send, { kind: 'sent', preview: plan });
  assert.equal(await readPendingStatus(scope), null);
  assert.deepEqual(calls.filter((call) => call.method === 'POST'), [
    { path: localStatusPath + '/preview', method: 'POST', body: { kind: 'transition', target: 'review' } },
    { path: localStatusPath + '/confirm/' + operation, method: 'POST', body: undefined },
  ]);
});

test('lost results survive restart and role loss; missing receipt is pending and only GET can reconcile', async () => {
  const { scope, state, calls } = fixture();
  const plan = await previewLocalStatus(scope, issue, 'review');
  state.confirm = async () => { throw new AuthError('network'); };
  assert.equal((await confirmLocalStatus(scope, plan, current)).kind, 'pending');
  const resumed = { ...scope };
  state.role = 'guest';
  await assert.rejects(recoverLocalStatus(resumed, current), { kind: 'forbidden' });
  state.role = 'member';
  state.receipt = async () => { throw new AuthError('missing', { status: 404, body: { error: 'no_receipt' } }); };
  assert.deepEqual(await recoverLocalStatus(resumed, current), { kind: 'pending', preview: plan });
  await assert.rejects(previewLocalStatus(resumed, issue, 'review'), { kind: 'conflict' });
  assert.equal((await confirmLocalStatus(resumed, plan, current)).kind, 'pending');
  state.receipt = async () => receipt;
  assert.deepEqual(await recoverLocalStatus(resumed, current), { kind: 'sent', preview: plan });
  assert.equal((await recoverLocalStatus(resumed, current)).kind, 'none');
  assert.equal(calls.filter(({ path }) => path.includes('/confirm/')).length, 1);
  assert.equal(calls.filter(({ path, method, body }) => path.includes('/receipt/') && method === 'GET' && body === undefined).length, 2);
});

test('receipt must match every preview field and the scoped actor before the journal is cleared', async () => {
  const { scope, state } = fixture();
  const plan = await previewLocalStatus(scope, issue, 'review');
  state.confirm = async () => ({ ...receipt, queue: [] });
  assert.equal((await confirmLocalStatus(scope, plan, current)).kind, 'pending');
  for (const patch of [{ actor: 'bob' }, { workspace: 'other' }, { issue: 'other' }, { operation: 'other' },
    { from: 'in_progress' }, { workflow_version: 3 }, { revision: 10 }, { handler: null }, { status: 'done' }, { kind: 'comment' }]) {
    state.receipt = async () => ({ ...receipt, ...patch });
    await assert.rejects(recoverLocalStatus(scope, current), { kind: 'protocol' });
    assert.deepEqual(await readPendingStatus(scope), plan);
  }
  await assert.rejects(readPendingStatus({ ...scope, userId: 'bob' }), { kind: 'storage' });
  await assert.rejects(readPendingStatus({ ...scope, issueId: 'other' }), { kind: 'forbidden' });
});

test('only exact stale-plan responses or a definitive first member rejection permit re-preview', async () => {
  for (const reason of ['preview_expired', 'preview_changed', 'member_required']) {
    const { scope, state } = fixture();
    const plan = await previewLocalStatus(scope, issue, 'review');
    const denied = reason === 'member_required';
    const failure = new AuthError(denied ? 'forbidden' : 'conflict', { status: denied ? 403 : 409, body: { error: reason } });
    state.confirm = async () => { throw denied ? failure : new AuthError('network'); };
    if (denied) {
      await assert.rejects(confirmLocalStatus(scope, plan, current), (error) => error === failure);
    } else {
      await confirmLocalStatus(scope, plan, current);
      state.receipt = async () => { throw new AuthError('missing', { status: 404, body: { error: 'route_unavailable' } }); };
      await assert.rejects(recoverLocalStatus(scope, current), { kind: 'missing' });
      assert.deepEqual(await readPendingStatus(scope), plan);
      state.receipt = async () => { throw failure; };
      await assert.rejects(recoverLocalStatus(scope, current), (error) => error === failure);
    }
    assert.equal(await readPendingStatus(scope), null);
  }
});

test('invalid edge, scope changes, and unreadable persistence prevent confirmation', async () => {
  const { scope, state, calls } = fixture();
  state.preview = { ...snapshot, revision: 7 };
  await assert.rejects(previewLocalStatus(scope, issue, 'review'), { kind: 'protocol' });
  state.preview = { ...snapshot, queue: ['other'] };
  await assert.rejects(previewLocalStatus(scope, issue, 'review'), { kind: 'protocol' });
  state.preview = snapshot;
  const plan = await previewLocalStatus(scope, issue, 'review');
  await assert.rejects(confirmLocalStatus({ ...scope, userId: 'bob' }, plan, current), { kind: 'protocol' });
  let active = true;
  const changing = { ...scope, storage: { ...scope.storage, write: async (value: string) => {
    await scope.storage.write(value);
    active = false;
  } } };
  await assert.rejects(confirmLocalStatus(changing, plan, () => active), { kind: 'sessionChange' });
  assert.equal(await readPendingStatus(scope), null);
  state.stored = '{';
  await assert.rejects(confirmLocalStatus(scope, plan, current), { kind: 'storage' });
  assert.equal(calls.filter(({ path }) => path.includes('/confirm/')).length, 0);
});

test('dedicated transition transport is bound to its exact lab, feature flag, route and request shape', async () => {
  const splitFlags = [process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS, process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS];
  try {
    const calls: string[] = [];
    const api = makeApi(async (url) => {
      calls.push(url);
      return { ok: true, status: 200, text: async () => '{}' };
    }, 'test');
    const send = (base: string, path: string, method: 'POST' | 'GET', body?: object) =>
      api.workspaceRequest(base, 'token', path, method, workspace.slug, body);
    const draft = { kind: 'transition', target: 'review' };
    process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS = '0';
    process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '1';
    await assert.rejects(send(lab, localStatusPath + '/confirm/' + operation, 'POST'), { kind: 'forbidden' });
    await assert.rejects(send(lab, localCommentPath + '/preview', 'POST', draft), { kind: 'forbidden' });
    process.env.EXPO_PUBLIC_LOCAL_TRANSITIONS = '1';
    process.env.EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS = '0';
    await assert.rejects(send('https://cloud.example', localStatusPath + '/preview', 'POST', draft), { kind: 'forbidden' });
    await assert.rejects(send(lab, localStatusPath + '/preview', 'POST', { ...draft, actor: 'bob' }), { kind: 'forbidden' });
    await assert.rejects(send(lab, localStatusPath + '/confirm/' + operation, 'POST', {}), { kind: 'forbidden' });
    await assert.rejects(send(lab, localStatusPath + '/receipt/' + operation, 'POST'), { kind: 'forbidden' });
    await assert.rejects(send(lab, localCommentPath + '/confirm/' + operation, 'POST'), { kind: 'forbidden' });
    await send(lab, localStatusPath + '/preview', 'POST', draft);
    assert.deepEqual(calls, [lab + localStatusPath + '/preview']);
  } finally {
    for (const [index, key] of ['EXPO_PUBLIC_LOCAL_TRANSITIONS', 'EXPO_PUBLIC_AETHERA93_LOCAL_COMMENTS'].entries()) {
      if (splitFlags[index] === undefined) delete process.env[key];
      else process.env[key] = splitFlags[index];
    }
  }
});
