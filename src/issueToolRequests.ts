import { AuthError, object } from './auth.ts';
import { assertWorkspace, requiredString, rows, textField, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type IssueToolsScope = { workspace: WorkspaceScope; connection: WorkspaceConnection; issueId: string; userId: string };

export function pathId(value: unknown) {
  const id = requiredString(value);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return id;
}

export function issueToolsPath(scope: IssueToolsScope) {
  return '/api/issues/' + pathId(scope.issueId);
}

export async function linkedPullRequests(scope: IssueToolsScope) {
  const result = object(await scope.connection.request(issueToolsPath(scope) + '/pull-requests', 'GET', scope.workspace.slug));
  return rows(result.pull_requests).map(row => {
    assertWorkspace(row, scope.workspace);
    const provider = requiredString(row.provider);
    const url = textField(row.html_url);
    let safeUrl = '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) safeUrl = parsed.href;
    } catch { /* Keep the PR readable when the upstream link is unavailable. */ }
    if (!Number.isSafeInteger(row.number) || Number(row.number) < 1) throw new AuthError('protocol');
    return {
      id: pathId(row.id), title: requiredString(row.title), state: requiredString(row.state), url: safeUrl,
      repository: requiredString(row.repo_owner) + '/' + requiredString(row.repo_name) + ' #' + row.number,
      checks: provider === 'github' ? row.snapshot_available === true ? textField(row.checks_rollup) || 'none' : 'unavailable'
        : textField(row.checks_conclusion) || 'unavailable',
      stale: row.snapshot_stale === true, fetched: textField(row.snapshot_fetched_at),
    };
  });
}

export async function quickActions(scope: IssueToolsScope) {
  const result = object(await scope.connection.request('/api/quick-actions', 'GET', scope.workspace.slug));
  return rows(result.quick_actions).map(row => {
    assertWorkspace(row, scope.workspace);
    return { id: pathId(row.id), title: requiredString(row.name), target: textField(row.target_name),
      targeted: !!row.assignee_type, enabled: row.status === 'active' && row.target_missing !== true };
  });
}

export async function renderQuickAction(scope: IssueToolsScope, id: string) {
  const path = issueToolsPath(scope) + '/quick-actions/' + pathId(id);
  return requiredString(object(await scope.connection.request(path + '/render', 'POST', scope.workspace.slug)).content);
}

export async function runQuickAction(scope: IssueToolsScope, id: string, approvedText: string, current: () => boolean) {
  if (await renderQuickAction(scope, id) !== approvedText) throw new AuthError('conflict');
  if (!current()) throw new AuthError('sessionChange');
  const path = issueToolsPath(scope) + '/quick-actions/' + pathId(id);
  const receipt = object(await scope.connection.request(path + '/run', 'POST', scope.workspace.slug));
  if (receipt.issue_id !== scope.issueId || receipt.quick_action_id !== id || receipt.author_type !== 'member' ||
      receipt.author_id !== scope.userId || !pathId(receipt.id)) throw new AuthError('protocol');
  return rows(receipt.trigger_outcomes ?? []).map(row => textField(row.outcome) || textField(row.status)).filter(Boolean);
}

export async function issueWakeups(scope: IssueToolsScope) {
  const result = await scope.connection.request(issueToolsPath(scope) + '/wakeups', 'GET', scope.workspace.slug);
  return rows(result).map(row => {
    assertWorkspace(row, scope.workspace);
    if (row.issue_id !== scope.issueId || !Number.isSafeInteger(row.revision)) throw new AuthError('protocol');
    return { id: pathId(row.id), agent: pathId(row.agent_id), agentName: textField(row.agent_name),
      instruction: textField(row.instruction), kind: textField(row.kind), enabled: row.enabled === true,
      revision: Number(row.revision), next: textField(row.next_fire_at), paused: textField(row.paused_reason) };
  });
}

export type Wakeup = Awaited<ReturnType<typeof issueWakeups>>[number];

export async function verifyWakeup(scope: IssueToolsScope, selected: Wakeup) {
  const visible = await issueWakeups(scope);
  const fresh = visible.find(rule => rule.id === selected.id && rule.agent === selected.agent);
  if (!fresh) throw new AuthError('forbidden');
  if (fresh.revision !== selected.revision) throw new AuthError('conflict');
}

export async function wakeupRuns(scope: IssueToolsScope, selected: Wakeup) {
  await verifyWakeup(scope, selected);
  const path = issueToolsPath(scope) + '/wakeups/' + pathId(selected.id) + '/runs';
  const result = rows(await scope.connection.request(path, 'GET', scope.workspace.slug));
  await verifyWakeup(scope, selected);
  return result.map(row => ({ id: pathId(row.id), status: requiredString(row.status),
    date: textField(row.created_at), note: textField(row.checkin_note) }));
}
