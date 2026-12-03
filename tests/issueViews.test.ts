import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import {
  commitBatch,
  listSavedViews,
  manageSavedView,
  previewBatch,
  queryIssueView,
  readSavedView,
} from '../src/issueViews.ts';
import { getIssue } from '../src/issues.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';
function setup() {
  const workspace = { id: 'ws', slug: 'team', name: '团队' },
    userId = 'alice';
  const view = {
    id: 'view',
    name: '复杂视图',
    workspace_id: 'ws',
    owner_id: 'alice',
    scope_type: 'workspace',
    visibility: 'workspace',
    revision: 2,
    definition_version: 1,
    query: { advancedFilter: { operator: 'or' } },
    display: { viewMode: 'gantt' },
  };
  const row = {
    id: 'a',
    workspace_id: 'ws',
    identifier: 'T-1',
    title: '稿件',
    project_id: 'p',
    revision: 1,
    status: 'todo',
    priority: 'low',
  };
  const state = { role: 'member', commitLost: false };
  const calls: { path: string; method: string; body?: Record<string, unknown> }[] = [];
  const connection = {
    request: async (path: string, method: string, slug: string, body?: Record<string, unknown>) => {
      assert.equal(slug, 'team');
      calls.push({ path, method, body });
      if (path.endsWith('/members')) return [{ user_id: 'alice', workspace_id: 'ws', role: state.role }];
      if (path === '/api/issues/a') return { ...row };
      if (path.startsWith('/api/issue-views?')) return [view];
      if (path === '/api/issue-views/view') {
        if (method === 'PATCH') {
          assert.ok(!Object.hasOwn(body!, 'query'));
          Object.assign(view, { name: body?.name, visibility: body?.visibility });
        }
        return { ...view };
      }
      if (path.startsWith('/api/issue-views/view/issues?'))
        return { issues: [row], next_cursor: null, has_more: false };
      if (path === '/api/issues/table/rows') return { rows: [{ issue: row }], next_cursor: null };
      if (path === '/api/issues/batch-update') {
        if (body?.dry_run) return { dry_run: true, results: [{ issue_id: 'a', outcome: 'would_update' }] };
        row.priority = 'high';
        row.revision++;
        if (state.commitLost) throw new AuthError('network');
        return { updated: 1, results: [{ issue_id: 'a', outcome: 'updated' }] };
      }
      throw Error(path);
    },
  } as WorkspaceConnection;
  return { s: { workspace, userId, connection }, state, calls, row, view };
}
test('evaluates saved advanced desktop filters on server, preserves definition on rename and rejects stale/shared writes', async () => {
  const f = setup();
  const [base] = await listSavedViews(f.s, '');
  assert.equal((await readSavedView(f.s, base, null)).issues[0].id, 'a');
  assert.ok(f.calls.some((r) => r.path.includes('/view/issues?limit=30&tz=')));
  const edited = await manageSavedView(f.s, base, { name: '重命名', shared: true }, () => true);
  assert.deepEqual(edited?.query, base.query);
  f.view.revision = 3;
  await assert.rejects(
    manageSavedView(f.s, base, null, () => true),
    { kind: 'conflict' }
  );
  f.view.owner_id = 'bob';
  f.view.visibility = 'private';
  await assert.rejects(listSavedViews(f.s, ''), { kind: 'protocol' });
});
test('my scope uses authenticated relation; batch needs a live unmodified selection and reconciles a lost response with reads', async () => {
  const f = setup();
  const results = await queryIssueView(
    f.s,
    { kind: 'my', relation: 'involved' },
    { status: 'todo', priority: '' },
    null
  );
  assert.deepEqual((f.calls[0].body?.query as { scope: unknown }).scope, { kind: 'my', relation: 'involved' });
  const plan = await previewBatch(f.s, results.issues, { priority: 'high' }, () => true);
  f.row.revision++;
  await assert.rejects(
    commitBatch(f.s, plan, () => true),
    { kind: 'conflict' }
  );
  const fresh = await getIssue(f.s.connection, f.s.workspace, 'a');
  const approved = await previewBatch(f.s, [fresh], { priority: 'high' }, () => true);
  await assert.rejects(
    commitBatch(f.s, approved, () => false),
    { kind: 'sessionChange' }
  );
  f.state.commitLost = true;
  const final = await commitBatch(f.s, approved, () => true);
  assert.equal(final[0].outcome, 'verified');
  assert.equal(f.calls.filter((r) => r.path.endsWith('batch-update') && !r.body?.dry_run).length, 1);
  f.state.role = 'guest';
  await assert.rejects(
    previewBatch(f.s, [fresh], { status: 'done' }, () => true),
    { kind: 'forbidden' }
  );
});
