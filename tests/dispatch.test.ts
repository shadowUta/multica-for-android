import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi, type Transport } from '../src/auth.ts';
import { canRetry, dispatchIssue, dispatchKey, matchingRun, readIntent } from '../src/dispatch.ts';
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
    write: 'queued' as 'queued' | 'deferred' | 'blocked' | 'no-outcome' |
      'drop-after' | 'drop-before' | 'timeout' | 'conflict' | 'forbidden',
    preview: true, membership: true, signedOut: false, freshRuntimeId: target.runtimeId,
    stored: null as string | null, failStorage: false, foreground: true,
  };
  const history = [{ ...run, id: 'run-before' }];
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
    if (path === '/api/agents/' + target.agentId) return respond({ ...agent, runtime_id: behavior.freshRuntimeId });
    if (path === issuePath + '/task-runs') return respond(history);
    if (path === issuePath + '/active-task') return respond({ tasks: [] });
    if (path === '/api/issues/preview-trigger') {
      assert.deepEqual(body, { issue_ids: [issueId], assignee_type: 'agent', assignee_id: target.agentId });
      return respond({
        total_count: behavior.preview ? 1 : 0,
        triggers: behavior.preview ? [{ issue_id: issueId, agent_id: target.agentId }] : [],
      });
    }
    if (path === issuePath && req.method === 'GET') return respond(issue);
    if (path === issuePath && req.method === 'PUT') {
      assert.ok(behavior.stored, 'Persist intent before making the write');
      assert.deepEqual(body, { assignee_type: 'agent', assignee_id: target.agentId, expected_revision: 8 });
      if (behavior.write === 'conflict') return respond({}, 409);
      if (behavior.write === 'forbidden') return respond({}, 403);
      if (behavior.write === 'drop-before') throw new Error('Request never arrived');
      if (behavior.write === 'timeout') {
        return await new Promise((_, reject) => {
          req.signal.addEventListener('abort', () => reject(new Error('Timed out')), { once: true });
        });
      }
      issue.revision += 1;
      issue.assignee_type = 'agent';
      issue.assignee_id = target.agentId;
      if (behavior.write === 'deferred' || behavior.write === 'blocked') {
        return respond({
          ...issue, run_outcome: {
            target_type: 'agent', target_id: target.agentId, status: behavior.write, reason_code: 'test-reason',
          },
        });
      }
      history.unshift(run);
      if (behavior.write === 'drop-after') throw new Error('Response was lost');
      return respond({
        ...issue, run_outcome: behavior.write === 'queued'
          ? { target_type: 'agent', target_id: target.agentId, status: 'queued', reason_code: 'queued' } : undefined,
      });
    }
    if (path === '/api/tasks/' + run.id + '/messages') {
      const message = { task_id: run.id, issue_id: issueId, seq: 1, type: 'text', content: 'TEST-1-OK' };
      return respond([message, message, { ...message, seq: 2, type: 'tool_result', content: 'raw trace' }]);
    }
    assert.fail('Unexpected mock path ' + path);
  };
  return { calls, transport, behavior, storage, issue, runtime, agent, history, run };
}

async function fixture() {
  const server = mockServer();
  let persisted = JSON.stringify({ origin, token: 'test-token', userId: user.id });
  const session = new PreviewSession(makeApi(server.transport, '0.2.0'), {
    read: async () => persisted,
    write: async (value) => { persisted = value; },
  });
  assert.equal(await session.restore(), true);
  const connection = session.workspaceConnection();
  const issue = await getIssue(connection, workspace, issueId);
  const storedKey = dispatchKey(origin, user.id, workspace.id, issueId);
  return {
    ...server, session, connection, key: storedKey, persisted: () => JSON.parse(persisted),
    submit: (retry = false) => dispatchIssue({
      connection, workspace, userId: user.id, issue, target, key: storedKey, storage: server.storage,
      retry, foreground: () => server.behavior.foreground,
    }),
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
  assert.equal(matching?.id, mock.run.id);
  assert.equal(matching?.runtimeId, target.runtimeId);
  assert.equal(matching?.result, 'TEST-1-OK');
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
    assert.equal(canRetry(reopened, data.issue, data.runs, data.active), false);
    assert.equal(matchingRun(reopened, data.issue, data.runs, user.id)?.id, 'run-new');
    await assert.rejects(mock.submit(true), { kind: 'unresolved' });
    assert.equal(mock.writeCount(), 1);
  }
});

test('allows an explicit retry after an unchanged issue and history are read back', async () => {
  const mock = await fixture();
  mock.behavior.write = 'drop-before';
  const pending = await mock.submit();
  const data = await mock.lookup();
  assert.equal(canRetry(pending, data.issue, data.runs, data.active), true);
  await assert.rejects(mock.submit(), { kind: 'unresolved' });
  mock.behavior.write = 'queued';
  assert.equal((await mock.submit(true)).outcome, 'queued');
  assert.equal(mock.writeCount(), 2);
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
    assert.equal(canRetry(receipt, data.issue, data.runs, data.active), false);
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

test('reports assignment conflicts and 403, and stops before PUT on a failed journal write', async () => {
  const mock = await fixture();
  mock.behavior.failStorage = true;
  await assert.rejects(mock.submit(), { kind: 'storage' });
  assert.equal(mock.writeCount(), 0);
  mock.behavior.failStorage = false;
  mock.behavior.write = 'conflict';
  await assert.rejects(mock.submit(), { kind: 'conflict' });
  assert.equal((await readIntent(mock.storage))?.outcome, 'rejected');
  mock.behavior.write = 'forbidden';
  await assert.rejects(mock.submit(), { kind: 'forbidden' });
  assert.equal(mock.issue.assignee_id, null);
  assert.equal(mock.writeCount(), 2);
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
