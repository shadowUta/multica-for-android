import { AuthError, object } from './auth.ts';
import { readNotification } from './personal.ts';
import { assertWorkspace, pathId, requiredString, rows, textField, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type PersonalScope = { connection: WorkspaceConnection; workspace: WorkspaceScope; userId: string };
type ItemAction = 'archive' | 'unarchive' | 'unread' | 'delete' | 'snooze' | 'unsnooze';
type BulkAction = 'archive-all' | 'archive-all-read' | 'archive-completed';
export type InboxTarget = { id: string; issueId?: string };

function changedCount(result: Record<string, unknown>) {
  if (typeof result.count !== 'number' || !Number.isSafeInteger(result.count) || result.count < 0) throw new AuthError('protocol');
  return result.count;
}

export async function archiveMany({ connection, workspace }: PersonalScope, action: BulkAction) {
  return changedCount(object(await connection.request('/api/inbox/' + action, 'POST', workspace.slug)));
}

export async function updateInboxItem({connection, workspace, userId}: PersonalScope, target: InboxTarget,
  action: ItemAction, until?: Date) {
  const base = '/api/inbox/' + pathId(target.id);
  if ((action === 'snooze' || action === 'unsnooze') && !target.issueId) throw new AuthError('request');
  if (action === 'snooze' && (!until || !Number.isFinite(+until) || +until <= Date.now())) throw new AuthError('request');
  const body = action === 'snooze' ? {until: until!.toISOString()} : action === 'unsnooze' ? {read: false} : undefined;
  const result = object(action === 'delete' ? await connection.request(base, 'DELETE', workspace.slug) :
    await connection.request(base + '/' + action, 'POST', workspace.slug, body));
  const count = changedCount(result);
  if (action === 'snooze' || action === 'unsnooze') {
    if (result.issue_id !== target.issueId) throw new AuthError('protocol');
  } else if (action !== 'delete') {
    const saved = readNotification(result, workspace, userId, action === 'archive');
    if (saved.id !== target.id || saved.issueId !== target.issueId || (action === 'unread' && saved.read)) throw new AuthError('protocol');
  }
  return count;
}

export async function archivedPage({connection, workspace, userId}: PersonalScope, cursor?: string) {
  const path = '/api/inbox/archived/page?limit=25' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
  const result = object(await connection.request(path, 'GET', workspace.slug));
  const items = rows(result.items).map(row => readNotification(row, workspace, userId, true));
  const next = result.next_cursor;
  if (typeof result.has_more !== 'boolean' || items.length > 25 || new Set(items.map(item => item.id)).size !== items.length ||
      (result.has_more ? !items.length || typeof next !== 'string' || !next || next === cursor : next != null)) throw new AuthError('protocol');
  return {items, next: typeof next === 'string' ? next : undefined};
}

export async function snoozedItems({connection, workspace}: PersonalScope) {
  return rows(await connection.request('/api/inbox/snoozed', 'GET', workspace.slug)).map(row => {
    const until = requiredString(row.snoozed_until);
    if (!Number.isFinite(Date.parse(until))) throw new AuthError('protocol');
    return {id: pathId(row.item_id), issueId: pathId(row.issue_id), title: textField(row.issue_title) ||
      textField(row.issue_identifier) || '议题通知', until};
  });
}

export const notificationGroups = {
  assignments: '任务指派', status_changes: '议题状态', comments: '评论与回复', squad_handoffs: '小队交接',
  chat_replies: '聊天回复', mentions: '提到我', reactions: '表情回应', updates: '议题更新',
  new_issues: '新议题', agent_activity: '智能体动态', system_notifications: '系统通知',
  others_issues: '关注他人的议题时',
  auto_archive_completed: '完成议题', auto_archive_on_agent_trigger: '启动智能体',
  auto_archive_on_comment: '发表评论', auto_archive_on_status: '开始处理议题',
  auto_archive_on_assignee: '更改负责人', auto_archive_on_priority: '更改优先级',
  auto_archive_on_project: '移动项目', auto_archive_on_dates: '更改日期', auto_archive_on_labels: '更改标签',
} as const;
export type Preference = keyof typeof notificationGroups;

function preferences(response: unknown, workspace: WorkspaceScope) {
  const raw = object(response);
  assertWorkspace(raw, workspace);
  const entries = object(raw.preferences);
  if (Object.values(entries).some(v => typeof v !== 'string')) throw new AuthError('protocol');
  return {values: entries as Record<string,string>, prompt: raw.auto_archive_prompt === true};
}
export async function getPreferences({connection, workspace}: PersonalScope) {
  return preferences(await connection.request('/api/notification-preferences', 'GET', workspace.slug), workspace);
}
export async function setPreference({connection, workspace}: PersonalScope, key: Preference, value: string) {
  if (!(key in notificationGroups) || !(key === 'others_issues' ? ['all','key_updates'] : ['all','muted']).includes(value)) {
    throw new AuthError('request');
  }
  const saved = preferences(await connection.request('/api/notification-preferences', 'PATCH', workspace.slug,
    {preferences: {[key]: value}}), workspace);
  if (saved.values[key] !== value) throw new AuthError('protocol');
}
export async function keepArchivePreferences({connection, workspace}: PersonalScope) {
  const saved = preferences(await connection.request('/api/notification-preferences/auto-archive-prompt', 'POST',
    workspace.slug, {preferences: {}}), workspace);
  if (saved.prompt) throw new AuthError('protocol');
}
