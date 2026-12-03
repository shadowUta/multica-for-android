import { AuthError, object } from './auth.ts';
import { readChatSession, readSession } from './personal.ts';
import type { PersonalScope } from './inboxActions.ts';
import { pathId } from './workspaces.ts';

export type ChatChange = {title: string} | {pinned: boolean} | {archived: boolean} | {project_id: string | null};

export async function changeChat({workspace, connection, userId}: PersonalScope, id: string, change: ChatChange) {
  let path = '/api/chat/sessions/' + pathId(id);
  let body = change;
  if ('title' in change) {
    const title = change.title.trim();
    if (!title || [...title].length > 200) throw new AuthError('request');
    body = {title};
  } else if ('pinned' in change) path += '/pin';
  else if ('archived' in change) path += '/archive';
  else if (change.project_id !== null) pathId(change.project_id);
  const updated = readSession(object(await connection.request(path, 'PATCH', workspace.slug, body)), workspace, userId);
  if (updated.id !== id || ('title' in body && updated.title !== body.title) ||
      ('pinned' in body && updated.pinned !== body.pinned) || ('archived' in body && updated.archived !== body.archived) ||
      ('project_id' in body && (updated.projectId ?? null) !== body.project_id)) throw new AuthError('protocol');
}

export async function deleteArchivedChat(scope: PersonalScope, id: string) {
  const session = await readChatSession(scope.connection, scope.workspace, scope.userId, id);
  if (!session.archived) throw new AuthError('conflict');
  await scope.connection.request('/api/chat/sessions/' + pathId(id), 'DELETE', scope.workspace.slug);
}
