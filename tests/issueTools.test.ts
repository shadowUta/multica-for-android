import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkedPullRequests, runQuickAction, wakeupRuns } from '../src/issueToolRequests.ts';
import { automationHistory, automationDetail, editAutomation, triggerAutomation } from '../src/autopilots.ts';
import { AuthError } from '../src/auth.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';

const workspace = { id: 'space', slug: 'team' };
const userId = 'member', issueId = 'issue';
function scope(request: WorkspaceConnection['request']) { return { workspace, userId, issueId, connection: { request } as WorkspaceConnection }; }

test('PR snapshots distinguish unavailable data, no checks, stale failures and provider results', async () => {
  const pr = { id: 'pr', workspace_id: workspace.id, provider: 'github', number: 14, title: 'Update',
    repo_owner: 'acme', repo_name: 'mobile', state: 'open', html_url: 'https://code.example/pr/14' };
  const api = scope(async (path, method, slug) => {
    assert.deepEqual([path, method, slug], ['/api/issues/issue/pull-requests', 'GET', workspace.slug]);
    return { pull_requests: [pr, { ...pr, id: 'two', snapshot_available: true }, { ...pr, id: 'three', snapshot_available: true,
      snapshot_stale: true, checks_rollup: 'failure' }, { ...pr, id: 'four', provider: 'gitlab', checks_conclusion: 'success',
      html_url: 'https://secret@code.example/private' }] };
  });
  const data = await linkedPullRequests(api);
  assert.deepEqual(data.map(row => row.checks), ['unavailable', 'none', 'failure', 'success']);
  assert.equal(data[2].stale, true);
  assert.equal(data[3].url, '');
  await assert.rejects(linkedPullRequests(scope(async () => ({ pull_requests: [{ ...pr, workspace_id: 'other' }] }))), { kind: 'protocol' });
});

test('Quick Action only runs after a matching fresh render and verifies the returned author and action', async () => {
  const posts: string[] = [];
  let author = userId, rendered = 'changed';
  const api = scope(async (path, method) => {
    assert.equal(method, 'POST'); posts.push(path);
    if (path.endsWith('/render')) return { content: rendered };
    return { id: 'comm', issue_id: issueId, author_type: 'member', author_id: author, quick_action_id: 'qa',
      trigger_outcomes: [{ status: 'deferred' }] };
  });
  await assert.rejects(runQuickAction(api, 'qa', 'approved', () => true), { kind: 'conflict' });
  rendered = 'approved';
  await assert.rejects(runQuickAction(api, 'qa', 'approved', () => false), { kind: 'sessionChange' });
  assert.ok(posts.every(path => path.endsWith('/render')));
  assert.deepEqual(await runQuickAction(api, 'qa', 'approved', () => true), ['deferred']);
  author = 'other';
  await assert.rejects(runQuickAction(api, 'qa', 'approved', () => true), { kind: 'protocol' });
});

test('does not display wakeup history if access to the target is withdrawn during the read', async () => {
  const selected = { id: 'rule', agent: 'agent', agentName: 'One', instruction: 'check', enabled: true, kind: 'event', next: '', revision: 3, paused: '' };
  let visible = true;
  const api = scope(async path => {
    if (path.endsWith('/runs')) {
      visible = false;
      return [{ id: 'r', status: 'completed', checkin_note: 'private' }];
    }
    return visible ? [{ id: selected.id, workspace_id: workspace.id, issue_id: issueId, agent_id: selected.agent, revision: 3 }] : [];
  });
  await assert.rejects(wakeupRuns(api, selected), { kind: 'forbidden' });
});

test('Autopilot reuses the persisted key after a lost response and refuses a stale edit', async () => {
  const keys: unknown[] = [];
  let pending: string | null = null, fail = true, updated = '1';
  const detail = { id: 'ap', title: 'Release', workspace_id: workspace.id, can_write: true, status: 'active' };
  const storage = { read: async () => pending, write: async (v: string) => { pending = v; } };
  const api = scope(async (path, method, slug, _body, _headers, key) => {
    assert.equal(slug, workspace.slug);
    if (method === 'GET' && path === '/api/autopilots/ap') return { autopilot: { ...detail, updated_at: updated }, triggers: [] };
    if (path.endsWith('/trigger')) {
      keys.push(key);
      if (fail) { fail = false; throw new AuthError('network'); }
      return { id: 'run', autopilot_id: 'ap', status: 'queued' };
    }
    throw Error('unexpected write');
  });
  const uuid = '11111111-2222-4444-8888-111122223333';
  await assert.rejects(triggerAutomation(api, 'ap', undefined, storage, () => uuid, () => true), { kind: 'network' });
  assert.equal(await storage.read(), uuid);
  assert.equal(await triggerAutomation(api, 'ap', undefined, storage, () => { throw Error('key changed'); }, () => true), 'queued');
  assert.deepEqual(keys, [uuid, uuid]);
  assert.equal(await storage.read(), 'null');
  const base = await automationDetail(api, 'ap');
  updated = '2';
  await assert.rejects(editAutomation(api, base, { status: 'paused' }, () => true), { kind: 'conflict' });
});

test('delivery history omits raw request data and checks workspace and rule identity', async () => {
  const row = { id: 'd', workspace_id: workspace.id, autopilot_id: 'ap', status: 'failed', raw_body: 'secret', signature_status: 'invalid' };
  const api = scope(async path => {
    assert.equal(path, '/api/autopilots/ap/deliveries?limit=20&offset=20');
    return { deliveries: [row], total: 21 };
  });
  const result = await automationHistory(api, 'ap', 'deliveries', 20);
  assert.equal(result.items[0].replayable, false);
  assert.ok(!JSON.stringify(result).includes('secret'));
  row.workspace_id = 'other';
  await assert.rejects(automationHistory(api, 'ap', 'deliveries', 20), { kind: 'protocol' });
});
