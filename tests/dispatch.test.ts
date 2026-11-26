import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi, type Transport } from '../src/auth.ts';
import {
  closeDispatchAttempt, dispatchIssue, dispatchKey, dispatchRecovery, matchingRun, readIntent, type Intent,
} from '../src/dispatch.ts';
import { getIssue, loadIssueRuns, loadRunMessages } from '../src/issues.ts';
import { PreviewSession } from '../src/session.ts';
import { loadDevices } from '../src/workspaces.ts';

const origin = 'https://preview.example.test';
const workspace = { id: 'ws-1', slug: 'test-space', name: 'Test Space' };
const user = { id: 'member-1', name: 'Tester', email: 'member@example.test' };
const issueId = 'issue-1';
const target = { runtimeId: 'runtime-1', agentId: 'agent-1' };
const issuePath = '/api/issues/' + issueId;

function mockServer() {
  const calls: Array<{ path: string; method: string; body?: unknown }> = [];
  const issue = {
    id: issueId, identifier: 'TEST-1', title: 'Harmless verification', status: 'todo', workspace_id: workspace.id,
    revision: 8, assignee_id: null as string | null, assignee_type: null as string | null,
  };
  const runtime = {
    id: target.runtimeId, name: 'Desktop', workspace_id: workspace.id, status: 'online',
    owner_id: 'machine-owner', visibility: 'private', shared_with: [user.id],
  };
  const agent = {
    id: target.agentId, name: 'Runner', workspace_id: workspace.id, runtime_bound: true,
    runtime_id: target.runtimeId, owner_id: 'agent-owner', permission_mode: 'public_to',
    invocation_targets: [{ target_type: 'member', target_id: user.id }],
  };
  const run = {
    id: 'run-new', agent_id: target.agentId, workspace_id: workspace.id, issue_id: issueId,
    runtime_id: target.runtimeId, status: 'completed', created_at: '2026-11-25T18:00:00Z',
    started_at: '2026-11-25T18:00:01Z', result: { output: 'TEST-1-OK' },
    attribution: {
      source: 'direct_human', precise: true, originator: { id: user.id },
      evidence: { kind: 'issue_assignment', ref_id: issueId },
    },
  };
  const behavior = {
    write: 'queued' as 'queued' | 'deferred' | 'blocked' | 'no-outcome' | 'drop-after' | 'drop-before' | 'timeout',
    preview: true, membership: true, signedOut: false, freshRuntimeId: target.runtimeId,
    stored: null as string | null, failStorage: false, foreground: true,
    refusal: undefined as { status: number; body: unknown; bodyLost?: boolean } | undefined,
    historyOffline: false,
  };
  const history = [{ ...run, id: 'run-before' }];
  const active: typeof history = [];
  const storage = {
    read: async () => behavior.stored,
    write: async (value: string) => {
      if (behavior.failStorage) throw new Error('Storage write failed');
      behavior.stored = value;
    },
  };
  function respond(value: unknown, status = 200) {
    return { status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(value) };
  }
  const transport: Transport = async (url, req) => {
    const parsed = new URL(url);
    const path = parsed.pathname;
    assert.equal(parsed.origin, origin);
    assert.equal(req.headers.Authorization, 'Bearer test-token');
    assert.equal(req.redirect, 'manual');
    const unscoped = path === '/api/me' || path === '/api/workspaces';
    assert.equal(req.headers['X-Workspace-Slug'], unscoped ? undefined : workspace.slug);
    const body: unknown = req.body === undefined ? undefined : JSON.parse(req.body);
    calls.push({ path, method: req.method, body });
    if (path === '/api/me') return respond(user);
    if (behavior.signedOut) return respond({}, 401);
    if (path === '/api/workspaces') return respond(behavior.membership ? [workspace] : []);
    if (path === '/api/runtimes') return respond([runtime]);
    if (path === '/api/agents') return respond([agent]);
    if (path === '/api/agents/' + agent.id) return respond({ ...agent, runtime_id: behavior.freshRuntimeId });
    if (path === issuePath + '/task-runs') {
      if (behavior.historyOffline) throw new Error('Cannot read history');
      return respond(history);
    }
    if (path === issuePath + '/active-task') return respond({ tasks: active });
    if (path === '/api/issues/preview-trigger') {
      assert.deepEqual(body, { issue_ids: [issueId], assignee_type: 'agent', assignee_id: agent.id });
      return respond({
        total_count: behavior.preview ? 1 : 0,
        triggers: behavior.preview ? [{ issue_id: issueId, agent_id: agent.id }] : [],
      });
    }
    if (path === issuePath && req.method === 'GET') return respond(issue);
    if (path === issuePath && req.method === 'PUT') {
      assert.ok(behavior.stored, 'Persist intent before making the write');
      assert.deepEqual(body, { assignee_type: 'agent', assignee_id: agent.id, expected_revision: issue.revision });
      if (behavior.refusal) {
        const { status, body, bodyLost } = behavior.refusal;
        return { status, ok: false, text: async () => {
          if (bodyLost) throw new Error('Response body interrupted');
          return typeof body === 'string' ? body : JSON.stringify(body);
        } };
      }
      if (behavior.write === 'drop-before') throw new Error('Request never arrived');
      if (behavior.write === 'timeout') {
        return await new Promise((_, reject) => {
          req.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
        });
      }
      issue.revision += 1;
      issue.assignee_type = 'agent';
      issue.assignee_id = agent.id;
      if (behavior.write === 'deferred' || behavior.write === 'blocked') {
        return respond({
          ...issue, run_outcome: {
            target_type: 'agent', target_id: agent.id, status: behavior.write, reason_code: 'test-reason',
          },
        });
      }
      history.unshift({ ...run, agent_id: agent.id });
      if (behavior.write === 'drop-after') throw new Error('Response was lost');
      return respond({
        ...issue, run_outcome: behavior.write === 'queued'
          ? { target_type: 'agent', target_id: agent.id, status: 'queued', reason_code: 'queued' } : undefined,
      });
    }
    if (path === '/api/tasks/' + run.id + '/messages') {
      const message = { task_id: run.id, issue_id: issueId, seq: 1, type: 'text', content: 'TEST-1-OK' };
      return respond([message, message, { ...message, seq: 2, type: 'tool_result', content: 'raw trace' }]);
    }
    assert.fail('Unexpected mock path ' + path);
  };
  return { calls, transport, behavior, storage, issue, runtime, agent, history, run, active };
}

async function fixture() {
  const server = mockServer();
  let persisted = JSON.stringify({ origin, token: 'test-token', userId: user.id });
  const sessionStorage = {
    read: async () => persisted,
    write: async (value: string) => { persisted = value; },
  };
  async function reopen() {
    const session = new PreviewSession(makeApi(server.transport, '0.2.2'), sessionStorage);
    assert.equal(await session.restore(), true);
    return session;
  }
  const session = await reopen();
  const connection = session.workspaceConnection();
  const issue = await getIssue(connection, workspace, issueId);
  const storedKey = dispatchKey(origin, user.id, workspace.id, issueId);
  const scope = {
    connection, workspace, key: storedKey, storage: server.storage, foreground: () => server.behavior.foreground,
  };
  return {
    ...server, session, connection, reopen, key: storedKey, persisted: () => JSON.parse(persisted),
    submit: (reviewedIssue = issue, selectedTarget = target) => dispatchIssue({
      ...scope, userId: user.id, issue: reviewedIssue, target: selectedTarget,
    }),
    close: (expected: Intent, reviewedIssue = issue) => closeDispatchAttempt({ ...scope, issue: reviewedIssue, expected }),
    writeCount: () => server.calls.filter((item) => item.method === 'PUT').length,
    lookup: () => loadIssueRuns(connection, workspace, issueId),
  };
}

test('locks simultaneous confirmations, sends the issue revision, and reads the attributed run and output', async () => {
  const mock = await fixture();
  const send = mock.submit();
  await assert.rejects(mock.submit(), { kind: 'busy' });
  const receipt = await send;
  assert.equal(receipt.outcome, 'queued');
  assert.deepEqual(receipt.before, ['run-before']);
  assert.equal(mock.writeCount(), 1);
  const data = await mock.lookup();
  const matching = matchingRun(receipt, data.issue, data.runs, user.id);
  assert.equal(matching?.run.id, mock.run.id);
  assert.equal(matching?.selectedRuntimeId, target.runtimeId);
  assert.equal(matching?.run.result, 'TEST-1-OK');
  assert.deepEqual(await loadRunMessages(mock.connection, workspace, issueId, mock.run.id), [[1, 'TEST-1-OK']]);
  mock.history.push({ ...mock.run, id: 'run-other' });
  const ambiguous = await mock.lookup();
  assert.equal(matchingRun(receipt, ambiguous.issue, ambiguous.runs, user.id), undefined);
});

test('a lost response or absent run_outcome stays unconfirmed after reading the persisted journal', async () => {
  for (const mode of ['drop-after', 'no-outcome'] as const) {
    const mock = await fixture();
    mock.behavior.write = mode;
    assert.equal((await mock.submit()).outcome, 'unconfirmed');
    const reopened = await readIntent(mock.storage);
    assert.ok(reopened);
    const data = await mock.lookup();
    assert.equal(dispatchRecovery(reopened, data), undefined);
    assert.equal(matchingRun(reopened, data.issue, data.runs, user.id)?.run.id, 'run-new');
    await assert.rejects(mock.submit(), { kind: 'unresolved' });
    assert.equal(mock.writeCount(), 1);
  }
});

test('blocks same-revision replays even with clean history and an unavailable original target', async () => {
  const mock = await fixture();
  mock.behavior.write = 'drop-before';
  const pending = await mock.submit();
  const data = await mock.lookup();
  assert.equal(dispatchRecovery(pending, data), 'needsNewRevision');
  await assert.rejects(mock.submit(), { kind: 'unresolved' });
  mock.agent.id = 'agent-replacement';
  mock.behavior.write = 'queued';
  await assert.rejects(mock.submit(data.issue, { ...target, agentId: mock.agent.id }), { kind: 'unresolved' });
  await assert.rejects(mock.close(pending, data.issue), { kind: 'unresolved' });
  assert.deepEqual(await readIntent(mock.storage), pending);
  assert.equal(mock.writeCount(), 1);
});

test('a timed-out write remains in the journal without automatic retry', async (context) => {
  const mock = await fixture();
  mock.behavior.write = 'timeout';
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const send = mock.submit();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(mock.writeCount(), 1);
  context.mock.timers.tick(15_000);
  assert.equal((await send).outcome, 'unconfirmed');
  assert.equal((await readIntent(mock.storage))?.outcome, 'unconfirmed');
  assert.equal(mock.writeCount(), 1);
});

test('preserves server-deferred and blocked outcomes without inferring a run from assignment', async () => {
  for (const mode of ['deferred', 'blocked'] as const) {
    const mock = await fixture();
    mock.behavior.write = mode;
    const receipt = await mock.submit();
    assert.equal(receipt.outcome, mode);
    assert.equal(receipt.reason, 'test-reason');
    const data = await mock.lookup();
    assert.equal(data.issue.assigneeId, target.agentId);
    assert.equal(matchingRun(receipt, data.issue, data.runs, user.id), undefined);
    assert.equal(dispatchRecovery(receipt, data), undefined);
  }
});

test('refuses writes for missing permission, offline equipment, a fresh rebind, and an empty trigger preview', async () => {
  const mock = await fixture();
  mock.runtime.shared_with = [];
  assert.equal((await loadDevices(mock.connection, workspace, user.id)).runtimes[0].selectable, false);
  await assert.rejects(mock.submit(), { kind: 'binding' });
  mock.runtime.shared_with = [user.id];
  mock.agent.invocation_targets = [];
  assert.equal((await loadDevices(mock.connection, workspace, user.id)).agents[0].callable, false);
  await assert.rejects(mock.submit(), { kind: 'binding' });
  mock.agent.invocation_targets = [{ target_type: 'member', target_id: user.id }];
  mock.runtime.status = 'offline';
  await assert.rejects(mock.submit(), { kind: 'offline' });
  mock.runtime.status = 'online';
  mock.behavior.freshRuntimeId = 'runtime-2';
  await assert.rejects(mock.submit(), { kind: 'binding' });
  mock.behavior.freshRuntimeId = target.runtimeId;
  mock.behavior.preview = false;
  await assert.rejects(mock.submit(), { kind: 'preflight' });
  mock.behavior.preview = true;
  mock.behavior.membership = false;
  await assert.rejects(mock.submit(), { kind: 'forbidden' });
  assert.equal(mock.writeCount(), 0);
  assert.equal(mock.behavior.stored, null);
});

test('stops before PUT on a failed journal write and recognizes scoped revision conflict and permission responses', async () => {
  const mock = await fixture();
  mock.behavior.failStorage = true;
  await assert.rejects(mock.submit(), { kind: 'storage' });
  assert.equal(mock.writeCount(), 0);
  mock.behavior.failStorage = false;
  mock.behavior.refusal = { status: 409, body: {
    code: 'revision_conflict', resource_type: 'issue', resource_id: issueId, expected_revision: 8, actual_revision: 9,
  } };
  assert.equal((await mock.submit()).reason, 'issue_revision_conflict');
  assert.equal((await readIntent(mock.storage))?.outcome, 'rejected');
  mock.behavior.refusal = { status: 403, body: { error: 'you do not have permission to assign work to this agent' } };
  assert.equal((await mock.submit()).reason, 'agent_forbidden');
  mock.behavior.refusal = { status: 403, body: {
    reason_code: 'project_access_blocked', error: "the agent's owner is not a member of this private project",
  } };
  assert.equal((await mock.submit()).reason, 'project_access_blocked');
  assert.equal(mock.issue.assignee_id, null);
  assert.equal(mock.writeCount(), 3);
});

test('ends an unknown attempt only on explicit confirmation after an ordinary edit, then uses the new revision', async () => {
  const mock = await fixture();
  mock.behavior.write = 'drop-before';
  await mock.submit();
  const pending = await readIntent(mock.storage);
  assert.ok(pending);
  await assert.rejects(mock.close(pending), { kind: 'unresolved' });
  mock.issue.revision = 9;
  mock.issue.title = 'Edited on another client';
  const data = await mock.lookup();
  assert.equal(dispatchRecovery(pending, data), 'finish');
  await assert.rejects(mock.submit(data.issue), { kind: 'unresolved' });
  const closing = mock.close(pending, data.issue);
  await assert.rejects(mock.submit(data.issue), { kind: 'busy' });
  await closing;
  assert.equal(mock.writeCount(), 1, 'Closing only updates the local journal');
  const closed = await readIntent(mock.storage);
  assert.equal(closed?.outcome, 'closed');
  assert.ok(closed);
  assert.equal(dispatchRecovery(closed, data), 'resume');
  mock.agent.id = 'agent-replacement';
  mock.behavior.write = 'queued';
  const receipt = await mock.submit(data.issue, { ...target, agentId: mock.agent.id });
  assert.equal(receipt.outcome, 'queued');
  assert.equal(receipt.revision, 9);
  assert.equal(mock.writeCount(), 2);
});

test('rechecks conflicting, missing or unreadable evidence when closing or confirming a new attempt', async () => {
  const mock = await fixture();
  mock.behavior.write = 'drop-before';
  const pending = await mock.submit();
  mock.issue.revision = 9;
  const data = await mock.lookup();
  const previousRun = mock.history[0];
  mock.history[0] = { ...previousRun, status: 'running' };
  await assert.rejects(mock.close(pending, data.issue), { kind: 'unresolved' });
  mock.history[0] = previousRun;
  mock.active.push(previousRun);
  await assert.rejects(mock.close(pending, data.issue), { kind: 'unresolved' });
  mock.active.pop();
  mock.history.pop();
  await assert.rejects(mock.close(pending, data.issue), { kind: 'unresolved' });
  mock.history.push(previousRun);
  mock.issue.assignee_id = target.agentId;
  mock.issue.assignee_type = 'agent';
  await assert.rejects(mock.close(pending, data.issue), { kind: 'unresolved' });
  mock.issue.assignee_id = mock.issue.assignee_type = null;
  mock.behavior.historyOffline = true;
  await assert.rejects(mock.close(pending, data.issue), { kind: 'network' });
  mock.behavior.historyOffline = false;
  mock.behavior.failStorage = true;
  await assert.rejects(mock.close(pending, data.issue), { kind: 'storage' });
  assert.deepEqual(await readIntent(mock.storage), pending);
  mock.behavior.failStorage = false;
  await mock.close(pending, data.issue);
  mock.history.push(mock.run);
  await assert.rejects(mock.submit(data.issue), { kind: 'unresolved' });
  assert.equal(mock.writeCount(), 1);
});

test('persists a verified target refusal and accepts an explicit confirmation with a replacement', async () => {
  for (const [error, reason] of [
    ['cannot assign to archived agent', 'agent_archived'],
    ['assignee_id does not refer to an agent of this workspace', 'agent_missing'],
  ]) {
    const mock = await fixture();
    mock.behavior.refusal = { status: 400, body: { error } };
    const receipt = await mock.submit();
    assert.equal(receipt.outcome, 'rejected');
    assert.equal(receipt.reason, reason);
    assert.deepEqual(await readIntent(mock.storage), receipt);
    mock.agent.id = 'agent-replacement';
    mock.behavior.refusal = undefined;
    const { issue } = await mock.lookup();
    assert.equal((await mock.submit(issue, { ...target, agentId: mock.agent.id })).outcome, 'queued');
    assert.equal(mock.writeCount(), 2);
  }
});

test('preserves ambiguous error responses and blocks a later write at the same revision', async () => {
  for (const response of [
    { status: 400, body: { error: 'other validation failure' } },
    { status: 403, body: {} },
    { status: 429, body: '<html>Too Many Requests</html>' },
    { status: 429, body: { error: 'too many requests' } },
    { status: 409, body: {
      code: 'revision_conflict', resource_type: 'issue', resource_id: 'other', expected_revision: 8, actual_revision: 9,
    } },
    { status: 400, body: { error: 'cannot assign to archived agent' }, bodyLost: true },
    { status: 502, body: { error: 'cannot assign to archived agent' } },
  ]) {
    const mock = await fixture();
    mock.behavior.refusal = response;
    const receipt = await mock.submit();
    assert.equal(receipt.outcome, 'unconfirmed');
    assert.deepEqual(await readIntent(mock.storage), receipt);
    await assert.rejects(mock.submit(), { kind: 'unresolved' });
    mock.behavior.refusal = { status: 400, body: { error: 'cannot assign to archived agent' } };
    await assert.rejects(mock.submit(), { kind: 'unresolved' });
    assert.deepEqual(await readIntent(mock.storage), receipt);
    assert.equal(mock.writeCount(), 1);
  }
});

test('reassesses a legacy status-only refusal and keeps its baseline through a later verified rejection', async () => {
  const mock = await fixture();
  mock.behavior.stored = JSON.stringify({
    ...target, revision: 8, before: ['run-before'], outcome: 'rejected', reason: 'forbidden',
  });
  const pending = await readIntent(mock.storage);
  assert.equal(pending?.outcome, 'unconfirmed');
  assert.ok(pending);
  await assert.rejects(mock.submit(), { kind: 'unresolved' });
  mock.issue.revision = 9;
  const { issue } = await mock.lookup();
  await mock.close(pending, issue);
  mock.behavior.refusal = { status: 400, body: { error: 'cannot assign to archived agent' } };
  assert.equal((await mock.submit(issue)).outcome, 'rejected');
  assert.deepEqual(await readIntent(mock.storage), { ...pending, outcome: 'closed', reason: 'agent_archived' });
  mock.history.push(mock.run);
  await assert.rejects(mock.submit(issue), { kind: 'unresolved' });
  assert.equal(mock.writeCount(), 1);
});

test('retains both unknown targets across restart and can associate evidence for either', async () => {
  const mock = await fixture();
  mock.behavior.write = 'drop-before';
  const first = await mock.submit();
  mock.issue.revision = 9;
  const initial = await mock.lookup();
  await mock.close(first, initial.issue);
  const replacement = { agentId: 'agent-replacement', runtimeId: 'replacement-runtime' };
  mock.agent.id = replacement.agentId;
  mock.agent.runtime_id = mock.runtime.id = mock.behavior.freshRuntimeId = replacement.runtimeId;
  const second = await mock.submit(initial.issue, replacement);
  assert.equal(second.outcome, 'unconfirmed');
  const restarted = (await mock.reopen()).workspaceConnection();
  const persisted = await readIntent(mock.storage);
  assert.deepEqual(persisted, second);
  assert.ok(persisted);
  assert.equal(persisted.agentId, replacement.agentId);
  assert.deepEqual(persisted.previous, [{ ...target, revision: 8 }]);
  const unchanged = await loadIssueRuns(restarted, workspace, issueId);
  assert.equal(dispatchRecovery(persisted, unchanged), 'needsNewRevision');
  await assert.rejects(dispatchIssue({
    connection: restarted, workspace, userId: user.id, issue: unchanged.issue, target: replacement,
    key: mock.key, storage: mock.storage, foreground: () => true,
  }), { kind: 'unresolved' });
  assert.equal(mock.writeCount(), 2);

  mock.issue.revision = 10;
  mock.issue.assignee_type = 'agent';
  for (const attempted of [target, replacement]) {
    mock.issue.assignee_id = attempted.agentId;
    mock.history.push({ ...mock.run, agent_id: attempted.agentId, runtime_id: 'actual-runtime' });
    const data = await loadIssueRuns(restarted, workspace, issueId);
    const possible = matchingRun(persisted, data.issue, data.runs, user.id);
    assert.equal(possible?.run.id, mock.run.id);
    assert.equal(possible?.selectedRuntimeId, attempted.runtimeId);
    assert.equal(possible?.run.runtimeId, 'actual-runtime');
    assert.equal(dispatchRecovery(persisted, data), undefined);
    mock.history.pop();
  }
});

test('removes a revoked credential and prevents a stale scoped connection from making requests', async () => {
  const mock = await fixture();
  mock.behavior.signedOut = true;
  await assert.rejects(mock.lookup(), { kind: 'signedOut' });
  assert.deepEqual(mock.persisted(), { origin });
  assert.equal(mock.session.snapshot().phase, 'login');
  const callCount = mock.calls.length;
  await assert.rejects(mock.lookup(), AuthError);
  assert.equal(mock.calls.length, callCount);
});
