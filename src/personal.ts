import { AuthError, object } from './auth.ts';
import { assertWorkspace, readAgent, requiredString, rows, textField, type WorkspaceScope, type WorkspaceConnection } from './workspaces.ts';

function resourceId(value: unknown) {
  const id = requiredString(value);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return id;
}

function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new AuthError('protocol');
  return value;
}

function unique<T extends { id: string }>(items: T[]) {
  if (new Set(items.map(({ id }) => id)).size !== items.length) throw new AuthError('protocol');
  return items;
}

export function readNotification(row: Record<string, unknown>, workspace: WorkspaceScope, userId: string, archived = false) {
  assertWorkspace(row, workspace);
  if (row.recipient_type !== 'member' || row.recipient_id !== userId || typeof row.read !== 'boolean' ||
      row.archived !== archived) throw new AuthError('protocol');
  const details = row.details == null ? {} : object(row.details);
  return {
    id: resourceId(row.id), title: requiredString(row.title), read: row.read,
    body: textField(row.body), createdAt: requiredString(row.created_at),
    issueId: row.issue_id == null ? undefined : resourceId(row.issue_id),
    projectId: row.issue_project_id == null ? null : resourceId(row.issue_project_id),
    commentId: details.comment_id == null ? undefined : resourceId(details.comment_id),
    identifier: textField(row.issue_identifier),
  };
}

export type InboxNotification = ReturnType<typeof readNotification>;
export const inboxLimit = 2_000;

export async function readInbox(connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string) {
  const [list, unread] = await Promise.allSettled([
    connection.request('/api/inbox', 'GET', workspace.slug)
      .then((body) => unique(rows(body).map((row) => readNotification(row, workspace, userId)))),
    connection.request('/api/inbox/unread-count', 'GET', workspace.slug)
      .then((body) => count(object(body).count)),
  ]);
  // A retryable failure on one endpoint must not mask denial on the other.
  for (const result of [list, unread]) {
    if (result.status === 'rejected' && !(result.reason instanceof AuthError &&
        ['network', 'server', 'rateLimit'].includes(result.reason.kind))) throw result.reason;
  }
  if (list.status === 'rejected') throw list.reason;
  if (unread.status === 'rejected') throw unread.reason;
  const notifications = list.value;
  if (notifications.length > inboxLimit) throw new AuthError('protocol');
  return { notifications, unread: unread.value };
}

export async function markNotificationRead(
  connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string, notification: InboxNotification,
) {
  // Upstream applies issue notifications to their entire issue group.
  if (notification.issueId || notification.read) throw new AuthError('protocol');
  const row = object(await connection.request(
    `/api/inbox/${resourceId(notification.id)}/read`, 'POST', workspace.slug,
  ));
  const updated = readNotification(row, workspace, userId);
  const changed = count(row.count);
  if (updated.id !== notification.id || updated.issueId || !updated.read || changed > 1) throw new AuthError('protocol');
  return changed;
}

export function readSession(row: Record<string, unknown>, workspace: WorkspaceScope, userId: string) {
  assertWorkspace(row, workspace);
  if (row.creator_id !== userId) throw new AuthError('protocol');
  return {
    id: resourceId(row.id), title: textField(row.title).trim() || '未命名会话',
    updatedAt: requiredString(row.updated_at), unread: count(row.unread_count),
    active: row.status === 'active', archived: row.status === 'archived', pinned: row.pinned === true,
    ...(row.agent_id!=null && {agentId:resourceId(row.agent_id)}),
    projectId: row.project_id == null ? undefined : resourceId(row.project_id),
  };
}

export async function listChatSessions(connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string, archived = false) {
  const path = archived ? '/api/chat/sessions?status=all' : '/api/chat/sessions';
  const sessions = unique(rows(await connection.request(path, 'GET', workspace.slug))
    .map((row) => readSession(row, workspace, userId)));
  return archived ? sessions.filter(session => session.archived) : sessions;
}

export async function listChatAgents(connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string) {
  const [members, agents] = await Promise.all([
    connection.request('/api/workspaces/' + resourceId(workspace.id) + '/members', 'GET', workspace.slug),
    connection.request('/api/agents', 'GET', workspace.slug),
  ]);
  const member = rows(members).find(row => row.user_id === userId && row.workspace_id === workspace.id);
  if (!member || !['member', 'admin', 'owner'].includes(textField(member.role))) throw new AuthError('forbidden');
  return unique(rows(agents).map(row => readAgent(row, workspace, userId)).filter(agent => agent.callable));
}

export async function createChatSession(connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string, agentId: string) {
  const response = object(await connection.request('/api/chat/sessions', 'POST', workspace.slug, { agent_id: resourceId(agentId) }));
  const session = readSession(response, workspace, userId);
  if (response.agent_id !== agentId || !session.active || response.project_id != null) throw new AuthError('protocol');
  return session;
}

export type ChatCursor = { createdAt: string; id: string };
const chatPageSize = 20;

export async function readChatSession(
  connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string, sessionId: string,
) {
  const path = `/api/chat/sessions/${resourceId(sessionId)}`;
  let privateFiles = false;
  const response = await connection.request(path, 'GET', workspace.slug, undefined, headers => {
    privateFiles = headers?.get('X-Multica-Chat-File-Access') === 'session-v1';
  });
  const session = readSession(object(response), workspace, userId);
  if (session.id !== sessionId) throw new AuthError('protocol');
  return { ...session, privateFiles };
}

export async function readChatPage(
  connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string, sessionId: string, cursor?: ChatCursor,
) {
  const path = `/api/chat/sessions/${resourceId(sessionId)}`;
  const query = cursor ? `&before_created_at=${encodeURIComponent(cursor.createdAt)}&before_id=${encodeURIComponent(cursor.id)}` : '';
  const page = object(await connection.request(`${path}/messages/page?limit=${chatPageSize}${query}`, 'GET', workspace.slug));
  const messages = unique(rows(page.messages).map((row) => {
    if (row.chat_session_id !== sessionId || (row.workspace_id !== undefined && row.workspace_id !== workspace.id) ||
        typeof row.content !== 'string' || row.message_kind === 'onboarding_kickoff') throw new AuthError('protocol');
    const attachments = unique(rows(row.attachments ?? []).map(file => {
      assertWorkspace(file, workspace);
      if (file.chat_message_id !== row.id || file.chat_session_id !== sessionId || file.issue_id != null ||
          file.comment_id != null) throw new AuthError('protocol');
      return { id: resourceId(file.id), name: requiredString(file.filename),
        mime: requiredString(file.content_type), size: count(file.size_bytes) };
    }));
    return {
      id: resourceId(row.id), role: requiredString(row.role),
      content: row.message_kind === 'wakeup' ? '' : row.content,
      kind: textField(row.message_kind), createdAt: requiredString(row.created_at),
      attachments,
    };
  }));
  if (page.limit !== chatPageSize || typeof page.has_more !== 'boolean' || messages.length > chatPageSize ||
      messages.some((row) => row.id === cursor?.id)) throw new AuthError('protocol');
  // The wire preserves chronological order even where timestamps have equal precision.
  let next: ChatCursor | undefined;
  if (page.has_more) {
    const token = object(page.next_cursor);
    const createdAt = requiredString(token.created_at);
    const id = resourceId(token.id);
    if (!Number.isFinite(Date.parse(createdAt)) || messages.length !== chatPageSize || id !== messages[0]?.id ||
        (cursor && Date.parse(createdAt) > Date.parse(cursor.createdAt))) throw new AuthError('protocol');
    next = { createdAt, id };
  } else if (page.next_cursor != null) throw new AuthError('protocol');
  // Message pages carry a session ID but omit the creator and workspace.
  // Recheck the scoped session before publishing either its title or history.
  const session = await readChatSession(connection, workspace, userId, sessionId);
  return { session, messages, next };
}
