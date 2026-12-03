import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { checkIssueDeletion, deleteReviewedIssue, mayDeleteIssue } from '../src/issueDeletion.ts';
import { readIssue } from '../src/issues.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'w', slug: 'demo', name: 'Demo' };
const userId = 'self';
const row = { workspace_id: 'w', id: 'issue', identifier: 'DEMO-1', title: 'Review this', revision: 1,
  creator_type: 'member', creator_id: userId, status: 'todo', project_id: 'p' };
const reviewed = readIssue(row, workspace);
const current = () => true;

function fixture() {
  const state = { role: 'member', agentOwner: 'self', agentWorkspace: 'w', issue: { ...row }, deletes: 0,
    after: undefined as AuthError['kind'] | undefined, readFailure: undefined as AuthError['kind'] | undefined,
    receipt: null as unknown, failure: undefined as AuthError | undefined };
  const request: WorkspaceConnection['request'] = async (path, method, slug, body) => {
    assert.equal(slug, 'demo');
    if (path === '/api/workspaces/w/members') return [{ role: state.role, user_id: userId, workspace_id: 'w' }];
    if (path === '/api/agents/agent') return { id: 'agent', workspace_id: state.agentWorkspace, owner_id: state.agentOwner };
    assert.equal(path, '/api/issues/issue');
    if (method === 'GET') {
      if (state.readFailure) throw new AuthError(state.readFailure);
      return state.issue;
    }
    assert.equal(method, 'DELETE');
    assert.equal(body, undefined);
    state.deletes++;
    state.readFailure = state.after;
    if (state.failure) throw state.failure;
    return state.receipt;
  };
  return { state, scope: { workspace, connection: { request } as WorkspaceConnection, userId } };
}

test('deletion follows workspace role, creator identity and current in-workspace agent ownership', async () => {
  const { scope, state } = fixture();
  for (const role of ['owner', 'admin']) {
    state.role = role;
    assert.equal(await mayDeleteIssue(scope, {}), true);
  }
  state.role = 'guest';
  assert.equal(await mayDeleteIssue(scope, reviewed), false);
  state.role = 'member';
  assert.equal(await mayDeleteIssue(scope, reviewed), true);
  assert.equal(await mayDeleteIssue(scope, { creatorId: 'other', creatorType: 'member' }), false);
  assert.equal(await mayDeleteIssue(scope, {}), false);
  const agent = { creatorId: 'agent', creatorType: 'agent' };
  assert.equal(await mayDeleteIssue(scope, agent), true);
  state.agentOwner = 'other';
  assert.equal(await mayDeleteIssue(scope, agent), false);
  state.agentWorkspace = 'unrelated';
  await assert.rejects(mayDeleteIssue(scope, agent), { kind: 'protocol' });
});

test('the final check rejects changed issue, revoked permission and stale view before the single DELETE', async () => {
  const { scope, state } = fixture();
  state.issue.revision = 2;
  await assert.rejects(deleteReviewedIssue(scope, reviewed, current), { kind: 'conflict' });
  state.issue = { ...row, project_id: 'another' };
  await assert.rejects(deleteReviewedIssue(scope, reviewed, current), { kind: 'conflict' });
  state.issue = { ...row };
  state.role = 'guest';
  await assert.rejects(deleteReviewedIssue(scope, reviewed, current), { kind: 'forbidden' });
  state.role = 'owner';
  await assert.rejects(deleteReviewedIssue(scope, reviewed, () => false), { kind: 'sessionChange' });
  assert.equal(state.deletes, 0);
  assert.equal(await deleteReviewedIssue(scope, reviewed, current), 'deleted');
  assert.equal(state.deletes, 1);
});

test('a lost delete response only checks visibility and cannot turn a 404 into a confirmed deletion', async () => {
  for (const [after, result] of [[undefined, 'present'], ['missing', 'unavailable'], ['forbidden', 'unavailable'], ['network', 'uncertain']] as const) {
    const { scope, state } = fixture();
    state.after = after;
    state.failure = new AuthError('server', { status: 502, body: null });
    assert.equal(await deleteReviewedIssue(scope, reviewed, current), result);
    assert.equal(await checkIssueDeletion(scope, row.id), result);
    assert.equal(state.deletes, 1);
  }
});
