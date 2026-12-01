import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError, makeApi, type Transport } from '../src/auth.ts';
import {
  creationRole, findCreationCandidateByIdentifier, findCreationCandidates, finishCreationAttempt,
  readCreationAttempt, submitIssue,
} from '../src/createIssue.ts';
import { PreviewSession } from '../src/session.ts';

const origin = 'https://fixture.example.test';
const workspace = { id: 'space-1', slug: 'fixture', name: 'Fixture' };
const user = { id: 'member-1', name: 'Tester', email: 'tester@example.test' };
const draft = { title: '验收任务', description: '隔离数据' };

async function fixture() {
  let journal: string | null = null;
  let saved = JSON.stringify({ origin, token: 'fixture-token', userId: user.id });
  const storage = { read: async () => journal, write: async (value: string) => { journal = value; } };
  const behavior = {
    role: 'member', refusal: 0, dropResponse: false, beforeResponse: async () => {}, posts: 0,
    incomplete: false, changedTotal: false, listOffsets: [] as number[], fields: {} as Record<string, unknown>,
  };
  const existing = {
    id: 'existing', number: 7, identifier: 'FIX-7', workspace_id: workspace.id, title: draft.title,
    description: draft.description, project_id: null as string | null, status: 'todo', creator_type: 'member', creator_id: user.id,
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
    if (path === '/api/projects/project-1') return reply({ id: 'project-1', workspace_id: workspace.id, title: '项目一' });
    if (path === '/api/issues' && req.method === 'GET') {
      assert.equal(target.searchParams.get('creator_id'), user.id);
      const offset = Number(target.searchParams.get('offset'));
      assert.equal(target.searchParams.get('limit'), '100');
      behavior.listOffsets.push(offset);
      const page = behavior.incomplete && offset > 0 ? [] : records.slice(offset, offset + 100);
      return reply({ issues: page.map((row) => ({ ...row, description: null })),
        total: records.length + (behavior.changedTotal && offset > 0 ? 1 : 0) });
    }
    if (path.startsWith('/api/issues/') && req.method === 'GET') {
      const reference = path.split('/').at(-1);
      const issue = records.find((row) => row.id === reference || row.identifier === reference);
      return issue ? reply(issue) : reply({}, 404);
    }
    assert.equal(path, '/api/issues');
    assert.equal(req.method, 'POST');
    assert.ok(await readCreationAttempt(storage));
    const body = JSON.parse(req.body!);
    assert.deepEqual(body, { ...draft, ...behavior.fields });
    behavior.posts += 1;
    if (behavior.refusal) return reply({ error: 'rejected' }, behavior.refusal);
    const issue = {
      ...existing, id: 'new', number: 8, identifier: 'FIX-8', title: body.title,
      description: body.description, project_id: typeof behavior.fields.project_id === 'string' ? behavior.fields.project_id : null,
      ...behavior.fields,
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
  assert.equal(await creationRole(scope), 'member');
  const first = submitIssue(scope, draft, () => true);
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'conflict' });
  const result = await first;
  assert.equal('issue' in result && result.issue.identifier, 'FIX-8');
  assert.equal(await readCreationAttempt(scope.storage), null);
  assert.equal(behavior.posts, 1);
});

test('creates in the confirmed project with all selected fields and forbids guests', async () => {
  const { scope, behavior } = await fixture();
  const projectDraft = { ...draft, projectId: 'project-1', status: 'in_review', priority: 'high',
    assignee: { type: 'member' as const, id: user.id, name: user.name } };
  behavior.fields = { project_id: 'project-1', status: 'in_review', priority: 'high', assignee_id: user.id, assignee_type: 'member' };
  const created = await submitIssue(scope, projectDraft, () => true);
  assert.ok('issue' in created);
  assert.equal(created.issue.projectId, projectDraft.projectId);
  assert.equal(created.issue.assigneeId, user.id);
  behavior.role = 'guest';
  assert.equal(await creationRole(scope), 'guest');
  await assert.rejects(submitIssue(scope, draft, () => true), { kind: 'forbidden' });
  assert.equal(behavior.posts, 1);
  assert.equal(await readCreationAttempt(scope.storage), null);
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

test('recovers an edited description from the 101st result and excludes identical older issues', async () => {
  const { scope, behavior, records } = await fixture();
  behavior.dropResponse = true;
  const result = await submitIssue(scope, draft, () => true);
  assert.ok('attempt' in result);
  records[0].description = 'Edited after creation';
  const template = records[0];
  records.unshift(...Array.from({ length: 100 }, (_, index) => ({
    ...template, title: 'Newer unrelated issue', id: 'later-' + index, number: 200 - index, identifier: 'FIX-' + (200 - index),
  })));
  const attempt = await readCreationAttempt(scope.storage);
  assert.deepEqual(attempt, result.attempt);
  assert.deepEqual(await submitIssue(scope, draft, () => true), result);
  const lookup = await findCreationCandidates(scope, attempt!);
  assert.equal(lookup.complete, true);
  assert.deepEqual(lookup.candidates.map((issue) => [issue.identifier, issue.description]), [
    ['FIX-8', 'Edited after creation'],
  ]);
  assert.deepEqual(behavior.listOffsets, [0, 0, 100, 0]);
  await assert.rejects(finishCreationAttempt(scope, attempt!), { kind: 'conflict' });
  assert.equal((await finishCreationAttempt(scope, attempt!, 'new'))?.identifier, 'FIX-8');
  assert.equal(behavior.posts, 1);
  assert.equal(await readCreationAttempt(scope.storage), null);
});

test('retains the pending record on a truncated page or changing total', async () => {
  const { scope, behavior, records } = await fixture();
  behavior.dropResponse = true;
  const result = await submitIssue(scope, draft, () => true);
  assert.ok('attempt' in result);
  records.unshift(...Array.from({ length: 100 }, (_, index) => ({
    ...records[0], title: 'Newer unrelated issue', id: 'later-' + index, number: 200 - index,
  })));
  for (const property of ['incomplete', 'changedTotal'] as const) {
    behavior[property] = true;
    assert.deepEqual(await findCreationCandidates(scope, result.attempt), { candidates: [], complete: false });
    await assert.rejects(finishCreationAttempt(scope, result.attempt), { kind: 'conflict' });
    assert.deepEqual(await readCreationAttempt(scope.storage), result.attempt);
    behavior[property] = false;
  }
  assert.equal(behavior.posts, 1);
});

test('finds a renamed issue by its number and keeps legacy project attempts readable', async () => {
  const { scope, records, behavior } = await fixture();
  behavior.dropResponse = true;
  const result = await submitIssue(scope, draft, () => true);
  assert.ok('attempt' in result);
  const legacy = { ...result.attempt, projectId: 'project-1' };
  await scope.storage.write(JSON.stringify(legacy));
  records[0].project_id = 'project-1';
  assert.deepEqual(await readCreationAttempt(scope.storage), legacy);
  assert.equal((await findCreationCandidates(scope, legacy)).candidates[0]?.id, 'new');
  records[0].title = 'Renamed';
  assert.equal((await findCreationCandidates(scope, legacy)).candidates.length, 0);
  assert.equal(await findCreationCandidateByIdentifier(scope, legacy, 'FIX-7'), undefined);
  const candidate = await findCreationCandidateByIdentifier(scope, legacy, ' fix-8 ');
  assert.equal(candidate?.title, 'Renamed');
  assert.equal((await finishCreationAttempt(scope, legacy, candidate?.id))?.identifier, 'FIX-8');
  assert.equal(behavior.posts, 1);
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
