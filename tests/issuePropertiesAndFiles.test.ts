import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthError } from '../src/auth.ts';
import { readDeliverables, verifyDeliverable, latestDeliverableLink } from '../src/issueDeliverables.ts';
import { normalizeProperty, displayProperty, readIssueProperties, saveProperty } from '../src/issueProperties.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const def = {
  id: 'prop',
  name: '颜色',
  type: 'select',
  archived: false,
  options: [
    { id: 'green', name: '绿', color: '#22aa33' },
    { id: 'blue', name: '蓝', color: '#2222aa' },
  ],
};
const actors = [
  { id: 'alice', name: '甲' },
  { id: 'bob', name: '乙' },
];
test('11 desktop issue property wire types preserve false, zero, ordering, multiline entries and current members', () => {
  const normalize = (type: string, value: Parameters<typeof normalizeProperty>[1]) =>
    normalizeProperty({ ...def, type }, value, actors);
  assert.equal(normalize('text', ' 你好\n 世界 '), ' 你好\n 世界 ');
  assert.equal(normalize('date', '2028-02-29'), '2028-02-29');
  assert.equal(normalize('checkbox', false), false);
  assert.equal(normalize('number', '0'), 0);
  assert.equal(normalize('url', ' https://example.org/文档 '), 'https://example.org/文档');
  assert.equal(normalize('select', 'blue'), 'blue');
  assert.deepEqual(normalize('multi_select', ['blue', 'green', 'blue']), ['green', 'blue']);
  assert.equal(normalize('actor', 'member:bob'), 'member:bob');
  assert.deepEqual(normalize('multi_actor', ['member:bob', 'member:alice', 'member:bob']), [
    'member:bob',
    'member:alice',
  ]);
  assert.deepEqual(normalize('multi_text', ['a\nb', 'b', 'b']), ['a\nb', 'b']);
  assert.deepEqual(normalize('multi_url', ['https://example.org/a']), ['https://example.org/a']);
  assert.equal(displayProperty({ ...def, type: 'actor' }, 'member:bob', actors), '乙');
  for (const [kind, value] of [
    ['date', '2027-02-29'],
    ['actor', 'agent:bob'],
    ['number', ''],
    ['url', 'about:blank'],
    ['select', 'red'],
    ['text', '   '],
  ]) {
    assert.throws(() => normalize(kind, value), AuthError);
  }
  assert.throws(() => normalize('multi_actor', Array(21).fill('member:bob')), AuthError);
});
function setup() {
  const issue = {
    id: 'issue',
    workspace_id: 'ws',
    identifier: 'T-4',
    project_id: 'project',
    status: 'todo',
    title: '测试',
    properties: {} as Record<string, unknown>,
  };
  const definition = {
    ...def,
    workspace_id: 'ws',
    updated_at: 'now',
    config: { options: def.options },
    archived_at: null as string | null,
  };
  const state = { writes: 0, drop: false, role: 'member', deleted: false };
  const attachment = (id: string, comment: string | null) => ({
    id,
    workspace_id: 'ws',
    issue_id: 'issue',
    comment_id: comment,
    comment_author_type: 'member',
    comment_author_id: 'alice',
    comment_created_at: '2026-01-01T00:00:00Z',
    filename: '报告.txt',
    content_type: id === 'b' ? 'TEXT/PLAIN; charset=utf-8' : 'text/plain',
    size_bytes: 2,
    created_at: '2026-01-01T00:00:00Z',
  });
  const connection = {
    request: async (path, method, slug, body) => {
      assert.equal(slug, 'team');
      if (path === '/api/issues/issue') return { ...issue, properties: { ...issue.properties } };
      if (path.endsWith('/members')) return [{ id: 'm', workspace_id: 'ws', user_id: 'alice', role: state.role }];
      if (path.startsWith('/api/properties?')) return { properties: [definition] };
      if (path.endsWith('/properties/prop')) {
        state.writes++;
        if (method === 'DELETE') delete issue.properties.prop;
        else issue.properties.prop = (body as { value: unknown }).value;
        if (state.drop) throw new AuthError('network');
        return { properties: { ...issue.properties }, issue_revision: 2 };
      }
      if (path.endsWith('/attachments'))
        return [attachment('a', 'first'), attachment('b', 'second'), attachment('c', null)];
      if (path.endsWith('/timeline?limit=50'))
        return {
          entries: [
            {
              id: 'second',
              actor_id: 'alice',
              actor_type: 'member',
              type: 'comment',
              actor_name: '甲',
              deleted_at: state.deleted ? 'now' : null,
              attachments: [attachment('b', 'second')],
            },
          ],
        };
      throw Error(path);
    },
  } as WorkspaceConnection;
  return {
    s: {
      connection,
      workspace: { id: 'ws', slug: 'team', name: '团队' },
      userId: 'alice',
      issueId: 'issue',
      projectId: 'project',
    },
    issue,
    definition,
    state,
  };
}
test('stale edits, changed schema, guest writes and switched project do not write', async () => {
  const { s, issue, definition, state } = setup();
  const [base] = (await readIssueProperties(s)).properties;
  issue.properties.prop = 'green';
  await assert.rejects(
    saveProperty(s, base, 'blue', () => true),
    /conflict/
  );
  delete issue.properties.prop;
  definition.archived_at = 'now';
  await assert.rejects(
    saveProperty(s, base, 'blue', () => true),
    /missing/
  );
  definition.archived_at = null;
  state.role = 'guest';
  await assert.rejects(
    saveProperty(s, base, 'blue', () => true),
    /forbidden/
  );
  state.role = 'member';
  await assert.rejects(
    saveProperty(s, base, 'blue', () => false),
    /sessionChange/
  );
  issue.project_id = 'elsewhere';
  await assert.rejects(
    saveProperty(s, base, 'blue', () => true),
    /missing/
  );
  assert.equal(state.writes, 0);
});
test('uncertain set is confirmed by GET, archived value can be explicitly cleared', async () => {
  const { s, definition, state } = setup();
  const [base] = (await readIssueProperties(s)).properties;
  state.drop = true;
  await saveProperty(s, base, 'blue', () => true);
  assert.equal(state.writes, 1);
  definition.archived_at = 'now';
  const [saved] = (await readIssueProperties(s)).properties;
  assert.equal(saved.value, 'blue');
  await assert.rejects(
    saveProperty(s, saved, 'green', () => true),
    /request/
  );
  await saveProperty(s, saved, null, () => true);
  assert.equal(state.writes, 2);
  assert.deepEqual((await readIssueProperties(s)).properties, []);
});
test('version inventory overlays tombstones and binds current issue; durable links encode each path component', async () => {
  const { s, state, issue } = setup();
  const files = await readDeliverables(s);
  assert.equal(files.length, 1);
  assert.deepEqual(
    files[0].versions.map((v) => v.id),
    ['a', 'b']
  );
  assert.equal(files[0].latest.actorName, '甲');
  state.deleted = true;
  await assert.rejects(verifyDeliverable(s, files[0].key, files[0].latest), /missing/);
  assert.equal((await readDeliverables(s))[0].latest.id, 'a');
  issue.project_id = 'private';
  await assert.rejects(readDeliverables(s), /missing/);
  assert.equal(
    latestDeliverableLink('https://ea.example', 'qa', 'QA-1', 'A/B #2.txt'),
    'https://ea.example/qa/issues/QA-1/deliverables/A%2FB%20%232.txt'
  );
});
