import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../src/auth.ts';
import { loadRunMessages } from '../src/issues.ts';
import { listTeamAgentRuns, loadTeamRun } from '../src/team.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'ws-1', slug: 'team', name: 'Team' };
const scope = { agentId: 'agent-1', runtimeId: 'runtime-1' };
const target = { id: 'run-1', issueId: 'issue-1' };
const agent = { id: scope.agentId, name: 'Runner', workspace_id: workspace.id,
  runtime_bound: true, runtime_id: scope.runtimeId };
const runtime = { id: scope.runtimeId, name: 'Pixel team host', workspace_id: workspace.id,
  owner_id: 'member-1', status: 'offline', visibility: 'private' };
const issue = { id: target.issueId, workspace_id: workspace.id, identifier: 'TEAM-1',
  project_id: 'project-1', status: 'in_progress', title: 'Fixture issue' };
const run = { id: target.id, issue_id: issue.id, workspace_id: workspace.id, agent_id: agent.id,
  runtime_id: runtime.id, status: 'failed', created_at: '2026-11-26T00:00:01Z', failure_reason: 'fixture_failure' };

function connection(request: WorkspaceConnection['request']): WorkspaceConnection {
  return { request } as WorkspaceConnection;
}

test('agent history uses the header cursor, and excludes restricted, issue-less and unrelated device rows', async () => {
  const scoped = connection(async (path, method, slug, _, readHeaders) => {
    assert.equal(path, '/api/agents/agent-1/tasks?limit=30&before=older%3A%3D');
    assert.equal(method, 'GET');
    assert.equal(slug, workspace.slug);
    readHeaders?.(new Headers({ 'X-Agent-Tasks-Next-Cursor': 'next' }));
    return [
      run,
      { ...run, id: 'other-device', runtime_id: 'runtime-2' },
      { ...run, id: 'doc-run', issue_id: '' },
      { ...run, id: 'hidden-run', restricted: true, issue_id: '' },
    ];
  });
  const history = await listTeamAgentRuns(scoped, workspace, scope, 'older:=');
  assert.equal(history.nextCursor, 'next');
  assert.deepEqual(history.runs.map(({ id }) => id), [run.id]);
  const foreign = connection(async () => [{ ...run, workspace_id: 'other' }]);
  await assert.rejects(listTeamAgentRuns(foreign, workspace, scope, ''), { kind: 'protocol' });
});

test('team run detail rechecks membership, runtime binding and issue project around issue history', async () => {
  let callCount = 0;
  let mode = 'normal';
  const scoped = connection(async (path) => {
    if (path === '/api/agents/agent-1') return agent;
    if (path === '/api/runtimes') return mode === 'device-revoked' ? [] : [runtime];
    if (path === '/api/issues/issue-1') {
      callCount += 1;
      return mode === 'moved' && callCount === 2 ? { ...issue, project_id: 'project-2' } : issue;
    }
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return mode === 'wrong-runtime' ? [{ ...run, runtime_id: 'runtime-2' }] : [run];
    assert.fail(path);
  });
  const read = () => loadTeamRun(scoped, workspace, 'member-1', scope, target);
  const detail = await read();
  assert.equal(detail.runs[0].reason, 'fixture_failure');
  assert.equal(detail.issue.projectId, 'project-1');
  mode = 'moved';
  callCount = 0;
  await assert.rejects(read(), { kind: 'missing' });
  mode = 'wrong-runtime';
  await assert.rejects(read(), { kind: 'missing' });
  mode = 'device-revoked';
  await assert.rejects(read(), { kind: 'missing' });
});

test('output uses the server sequence, collapses duplicates and rejects foreign and ambiguous records', async () => {
  const first = { task_id: run.id, issue_id: issue.id, seq: 1, type: 'text', content: 'First' };
  const error = { ...first, seq: 5, type: 'error', content: 'Failed' };
  const tool = { ...first, seq: 3, type: 'tool_use', tool: 'Read', input: { detail: 'private' } };
  const read = (messages: object[]) => loadRunMessages(connection(async () => messages), workspace, issue.id, run.id);
  assert.deepEqual(await read([error, tool, first, error, { ...tool, seq: 4, type: 'tool_result' }]),
    [[1, 'First'], [3, '调用工具 · Read'], [5, '执行错误 · Failed']]);
  assert.deepEqual(await read([]), []);
  for (const invalid of [
    { ...first, task_id: 'other-task' },
    { ...first, issue_id: 'other-issue' },
    { ...first, workspace_id: 'other-workspace' },
    { ...first, content: 'Conflicting sequence' },
  ]) {
    await assert.rejects(read([first, invalid]), (error: unknown) => error instanceof AuthError && error.kind === 'protocol');
  }
});
