import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { updateIssue, UnconfirmedIssueChange } from '../src/issueMutations.ts';
import { readIssue } from '../src/issues.ts';
import { runCommand } from '../src/runControls.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'w', slug: 'demo', name: 'Demo' };
const userId = 'human';
const initial = { id: 'i', workspace_id: 'w', identifier: 'D-1', title: 'Before', description: 'One',
  status: 'todo', revision: 4, priority: 'low', project_id: 'p', assignee_type: null, assignee_id: null };
const base = readIssue(initial, workspace);
const member = [{ user_id: userId, workspace_id: 'w', role: 'member' }];
const yes = () => true;

test('issue edit writes changed fields with their original bases, then verifies committed values after a lost response', async () => {
  let row = { ...initial };
  let puts = 0;
  const connection = { request: async (path: string, method = 'GET', slug?: string, body?: object) => {
    assert.equal(slug, workspace.slug);
    if (path.endsWith('/members')) return member;
    assert.equal(path, '/api/issues/i');
    if (method === 'GET') return row;
    puts++;
    assert.deepEqual(body, { expected_revision: 4, title_base: 'Before', title: 'After', description_base: 'One',
      description: '', priority: 'high', project_id: null });
    row = { ...row, title: 'After', description: '', priority: 'high', project_id: '', revision: 5 };
    throw new AuthError('network');
  } } as WorkspaceConnection;
  const scope = { connection, workspace, userId };
  assert.equal((await updateIssue(scope, base, { title: 'After', description: '', priority: 'high', projectId: '' }, yes)).revision, 5);
  await assert.rejects(updateIssue(scope, base, { status: 'done' }, yes), { kind: 'missing' });
  assert.equal(puts, 1);
});

test('a guest, stale revision or inactive view cannot submit a transition, unmatched readback is uncertain', async () => {
  let role = 'guest', revision = 4, puts = 0;
  const connection = { request: async (path: string, method = 'GET', _slug?: string, body?: object) => {
    if (path.endsWith('/members')) return [{ ...member[0], role }];
    if (method === 'PUT') { puts++; assert.deepEqual(body, { status: 'done', expected_revision: 4 }); revision++; }
    return { ...initial, revision };
  } } as WorkspaceConnection;
  const save = (active = true) => updateIssue({ connection, workspace, userId }, base, { status: 'done' }, () => active);
  await assert.rejects(save(), { kind: 'forbidden' });
  role = 'member'; revision = 5;
  await assert.rejects(save(), { kind: 'conflict' });
  revision = 4;
  await assert.rejects(save(false), { kind: 'sessionChange' });
  await assert.rejects(save(), UnconfirmedIssueChange);
  assert.equal(puts, 1);
});

test('cancel/rerun scope, persisted unknown response and read-only recovery', async () => {
  let saved: string | null = null;
  let posts = 0, cancelled = false, child = false, unrelated = false;
  const source = { id: 'run', issue_id: 'i', workspace_id: 'w', agent_id: 'a', status: 'running' };
  const connection = { request: async (path: string, method = 'GET') => {
    if (path.endsWith('/members')) return member;
    if (path.endsWith('active-task')) return { tasks: [] };
    if (path.endsWith('task-runs')) return [{ ...source, status: cancelled ? 'cancelled' : 'running' },
      ...(child ? [{ ...source, id: 'child', attribution: { rerun_of_task_id: 'run', originator: { id: unrelated ? 'other' : userId } } }] : [])];
    assert.equal(method, 'POST'); assert.ok(saved);
    posts++;
    if (path === '/api/tasks/run/cancel') { cancelled = true; return { ...source, status: 'cancelled' }; }
    assert.equal(path, '/api/tasks/run/rerun');
    throw new AuthError('network');
  } } as WorkspaceConnection;
  const scope = { workspace, userId, connection, issueId: 'i', runId: 'run', key: 'w.human.i.run',
    storage: { read: async () => saved, write: async (value: string) => { saved = value; } } };
  const verify = async () => {};
  assert.deepEqual(await runCommand(scope, 'cancel', verify, yes), { pending: false, id: 'run' });
  assert.deepEqual(await runCommand(scope, 'rerun', verify, yes), { pending: true });
  child = true; unrelated = true;
  assert.equal((await runCommand(scope, 'rerun', verify, yes)).pending, true);
  unrelated = false;
  assert.deepEqual(await runCommand(scope, 'check', verify, yes), { pending: false, id: 'child' });
  assert.equal(posts, 2);
});
