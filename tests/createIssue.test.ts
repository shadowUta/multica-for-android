import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi, type Transport } from '../src/auth.ts';
import {
  findCreationCandidates, finishCreationAttempt, loadCreateOptions, readCreationAttempt, submitIssue,
} from '../src/createIssue.ts';
import { PreviewSession } from '../src/session.ts';

const origin = 'https://fixture.example.test';
const workspace = { id: 'space-1', slug: 'fixture', name: 'Fixture' };
const user = { id: 'member-1', name: 'Tester', email: 'tester@example.test' };
const project = { id: 'project-1', title: 'Project', workspace_id: workspace.id, workflow_id: null, archived_at: null };
const draft = { title: '验收任务', description: '隔离数据', projectId: project.id };

async function fixture() {
  let journal: string | null = null;
  let saved = JSON.stringify({ origin, token: 'fixture-token', userId: user.id });
  const storage = { read: async () => journal, write: async (value: string) => { journal = value; } };
  const behavior = {
    role: 'member', handler: 'none', refusal: 0, dropResponse: false, beforeResponse: async () => {}, posts: 0,
  };
  const existing = {
    id: 'existing', number: 7, identifier: 'FIX-7', workspace_id: workspace.id, title: draft.title,
    description: draft.description, project_id: project.id, status: 'todo', creator_type: 'member', creator_id: user.id,
    revision: 1, assignee_id: null, assignee_type: null,
  };
  const records = [existing];
  const reply = (body: unknown, status = 200) => ({
    status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body),
  });
  const transport: Transport = async (url, req) => {
    const target = new URL(url);
    assert.equal(target.origin, origin);
    assert.equal(req.headers.Authorization, 'Bearer fixture-token');
    const path = target.pathname;
    if (path === '/api/me') return reply(user);
    if (path === '/api/workspaces/space-1/members') {
      assert.match(req.headers['X-Client-Capabilities'], /workspace-guests-v1/);
      return reply([{ workspace_id: workspace.id, user_id: user.id, role: behavior.role }]);
    }
    assert.equal(req.headers['X-Workspace-Slug'], workspace.slug);
    if (path === '/api/projects') return reply({ projects: [project], has_more: false });
    if (path === '/api/projects/' + project.id) return reply(project);
    if (path === '/api/issue-workflows') return reply({ workflows: [{
      id: 'default', workspace_id: workspace.id, is_default: true,
      steps: [{ status_key: 'todo', handler: { type: behavior.handler } }],
    }] });
    if (path === '/api/issues' && req.method === 'GET') {
      assert.equal(target.searchParams.get('creator_id'), user.id);
      return reply({ issues: records.map((row) => ({ ...row, description: null })), total: records.length });
    }
    if (path.startsWith('/api/issues/') && req.method === 'GET') {
      return reply(records.find((row) => path === '/api/issues/' + row.id));
    }
    assert.equal(path, '/api/issues');
    assert.equal(req.method, 'POST');
    assert.ok(await readCreationAttempt(storage));
    const body = JSON.parse(req.body!);
    assert.deepEqual(Object.keys(body).sort(), ['description', 'project_id', 'title']);
    behavior.posts += 1;
    if (behavior.refusal) return reply({ error: 'rejected' }, behavior.refusal);
    const issue = {
      ...existing, id: 'new', number: 8, identifier: 'FIX-8', title: body.title,
      description: body.description, project_id: body.project_id,
    };
    records.unshift(issue);
    await behavior.beforeResponse();
    if (behavior.dropResponse) throw new Error('Response lost');
    return reply(issue, 201);
  };
  const session = new PreviewSession(makeApi(transport, 'test'), {
    read: async () => saved, write: async (value) => { saved = value; },
  });
  assert.equal(await session.restore(), true);
  const scope = { workspace, userId: user.id, connection: session.workspaceConnection(), key: 'test-create', storage };
  return { scope, session, behavior, records };
}

test('uses only the confirmed fields and locks simultaneous create submissions', async () => {
  const { scope, behavior } = await fixture();
  assert.equal((await loadCreateOptions(scope)).projects[0].available, true);
  const first = submitIssue(scope, draft, () => true);
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'conflict' });
  const result = await first;
  assert.equal('issue' in result && result.issue.identifier, 'FIX-8');
  assert.equal(await readCreationAttempt(scope.storage), null);
  assert.equal(behavior.posts, 1);
});

test('forbids guests and refuses changed or auto-assignment project workflows before posting', async () => {
  const { scope, behavior } = await fixture();
  assert.equal((await loadCreateOptions(scope)).projects[0].available, true);
  behavior.handler = 'agent';
  assert.equal((await loadCreateOptions(scope)).projects[0].available, false);
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'request' });
  behavior.role = 'guest';
  assert.equal((await loadCreateOptions(scope)).role, 'guest');
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'forbidden' });
  assert.equal(behavior.posts, 0);
});

test('keeps the draft retryable after explicit 400, 403 and duplicate 409 responses', async () => {
  const { scope, behavior } = await fixture();
  for (const [status, kind] of [[400, 'request'], [403, 'forbidden'], [409, 'conflict']] as const) {
    behavior.refusal = status;
    await assert.rejects(submitIssue(scope, draft, () => true), { kind });
    assert.equal(await readCreationAttempt(scope.storage), null);
  }
  assert.equal(behavior.posts, 3);
});

test('a lost response is reconciled via scoped reads and excludes identical preexisting issues', async () => {
  const { scope, behavior, records } = await fixture();
  behavior.dropResponse = true;
  const result = await submitIssue(scope, draft, () => true);
  assert.ok('attempt' in result);
  records.unshift({ ...records[0], id: 'different', number: 9, identifier: 'FIX-9', description: 'other' });
  const attempt = await readCreationAttempt(scope.storage);
  assert.deepEqual(attempt, result.attempt);
  assert.deepEqual(await submitIssue(scope, draft, () => true), result);
  assert.deepEqual((await findCreationCandidates(scope, attempt!)).map((issue) => issue.identifier), ['FIX-8']);
  await assert.rejects(finishCreationAttempt(scope, attempt!), { kind: 'conflict' });
  assert.equal((await finishCreationAttempt(scope, attempt!, 'new'))?.identifier, 'FIX-8');
  assert.equal(behavior.posts, 1);
  assert.equal(await readCreationAttempt(scope.storage), null);
});

test('a session change in flight discards the receipt and preserves the original account journal', async () => {
  const { scope, session, behavior } = await fixture();
  behavior.beforeResponse = async () => { assert.equal(await session.logout(), true); };
  const result = await submitIssue(scope, draft, () => true);
  assert.ok('attempt' in result);
  assert.deepEqual(await readCreationAttempt(scope.storage), result.attempt);
  await assert.rejects(findCreationCandidates(scope, result.attempt), { kind: 'signedOut' });
  assert.equal(behavior.posts, 1);
});

test('never sends a create request if the journal cannot be persisted', async () => {
  const { scope, behavior } = await fixture();
  scope.storage.write = async () => { throw new AuthError('storage'); };
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'storage' });
  assert.equal(behavior.posts, 0);
});
