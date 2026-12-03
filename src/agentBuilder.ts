import { AuthError, object } from './auth.ts';
import { builderMessageText, emptyBuilderDraft, storedBuilderDraft, type BuilderDraft, type BuilderRuntime } from './agentBuilderProtocol.ts';
import type { AgentSettingsScope } from './agentSettings.ts';
import { readChatSession } from './personal.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, readRuntime, requiredString, rows, textField } from './workspaces.ts';

const studio = '/api/agent-builder/sessions';
type Scope = AgentSettingsScope;
export type BuilderSession = { id: string; title: string; runtimeId: string; draft: BuilderDraft; last: string };
export function ensureBuilderActive(current: () => boolean) { if (!current()) throw new AuthError('sessionChange'); }
async function member(s: Scope) {
  const viewer = await readPreviewMember(s.connection, s.workspace, s.userId);
  if (!['admin', 'member', 'owner'].includes(viewer.role)) throw new AuthError('forbidden');
  return viewer;
}
export async function builderRuntimes(s: Scope): Promise<BuilderRuntime[]> {
  await member(s);
  return rows(await s.connection.request('/api/runtimes', 'GET', s.workspace.slug)).flatMap(row => {
    const device = readRuntime(row, s.workspace, s.userId);
    if (!device.selectable || device.status !== 'online' || row.runtime_mode === 'cloud' || row.provider === 'qoder_cloud') return [];
    return [{ id: pathId(device.id), name: device.name, provider: requiredString(row.provider) }];
  });
}
export async function builderDirectory(s: Scope) {
  const viewer = await member(s);
  const skills = rows(await s.connection.request('/api/skills', 'GET', s.workspace.slug)).flatMap(row => {
    assertWorkspace(row, s.workspace);
    return row.archived_at ? [] : [{ id: pathId(row.id), name: requiredString(row.name), description: textField(row.description) }];
  });
  return { skills, members: [...viewer.names].map(([id, name]) => ({ id: pathId(id), name: name || id })) };
}
export async function builderSessions(s: Scope): Promise<BuilderSession[]> {
  await member(s);
  return rows(object(await s.connection.request(studio, 'GET', s.workspace.slug)).sessions).map(row => ({
    id: pathId(row.session_id), title: textField(row.title), runtimeId: row.runtime_id ? pathId(row.runtime_id) : '',
    draft: storedBuilderDraft(row.draft), last: builderMessageText(textField(row.last_message_role), textField(row.last_message_content)),
  }));
}
export async function startBuilder(s: Scope, runtimeId: string, current: () => boolean, draft: BuilderDraft = emptyBuilderDraft) {
  if (!(await builderRuntimes(s)).some(r => r.id === runtimeId)) throw new AuthError('forbidden');
  ensureBuilderActive(current);
  const row = object(await s.connection.request(studio, 'POST', s.workspace.slug, {
    runtime_id: runtimeId, ...(draft.model && { model: draft.model }),
  }));
  if (row.runtime_id !== runtimeId) throw new AuthError('protocol');
  const id = pathId(row.session_id);
  pathId(row.builder_agent_id);
  ensureBuilderActive(current);
  // New, empty sessions become listable only after a message or a stored draft.
  await s.connection.request(studio + '/' + id + '/draft', 'PUT', s.workspace.slug, { draft });
  return { id, title: '新建智能体', runtimeId, draft, last: '' };
}
export async function builderTranscript(s: Scope, id: string) {
  const url = '/api/chat/sessions/' + pathId(id);
  const [messages, pending, opened] = await Promise.all([
    s.connection.request(url + '/messages', 'GET', s.workspace.slug),
    s.connection.request(url + '/pending-task', 'GET', s.workspace.slug),
    builderSessions(s),
  ]);
  const session = opened.find(item => item.id === id);
  if (!session || !(await readChatSession(s.connection, s.workspace, s.userId, id)).active) throw new AuthError('missing');
  const items = rows(messages).map(row => {
    if (row.chat_session_id !== id || (row.workspace_id != null && row.workspace_id !== s.workspace.id)) throw new AuthError('protocol');
    return { id: pathId(row.id), role: requiredString(row.role), content: textField(row.content),
      failed: !!row.failure_reason || row.message_kind === 'no_response' };
  });
  return { items, pending: !!object(pending).task_id, session };
}
export async function persistBuilderDraft(s: Scope, session: BuilderSession, draft: BuilderDraft, current: () => boolean) {
  const actual = (await builderSessions(s)).find(item => item.id === session.id);
  if (!actual) throw new AuthError('missing');
  ensureBuilderActive(current);
  if (actual.runtimeId !== session.runtimeId) throw new AuthError('conflict');
  if (JSON.stringify(actual.draft) === JSON.stringify(draft)) return;
  if (JSON.stringify(actual.draft) !== JSON.stringify(session.draft)) throw new AuthError('conflict');
  await s.connection.request(studio + '/' + pathId(session.id) + '/draft', 'PUT', s.workspace.slug, { draft });
}
export async function changeBuilderRuntime(s: Scope, session: BuilderSession, id: string, current: () => boolean) {
  if (!(await builderRuntimes(s)).some(r => r.id === id)) throw new AuthError('forbidden');
  const fresh = await builderTranscript(s, session.id);
  if (fresh.pending || fresh.session.runtimeId !== session.runtimeId) throw new AuthError('conflict');
  ensureBuilderActive(current);
  const reply = object(await s.connection.request(studio + '/' + pathId(session.id) + '/runtime', 'PATCH', s.workspace.slug, { runtime_id: id }));
  if (reply.runtime_id !== id) throw new AuthError('protocol');
  return { ...fresh.session, runtimeId: id };
}
export async function closeBuilder(s: Scope, id: string, discard: boolean, current: () => boolean) {
  if (!(await builderSessions(s)).some(item => item.id === id)) throw new AuthError('missing');
  ensureBuilderActive(current);
  const url = '/api/chat/sessions/' + pathId(id);
  if (discard) await s.connection.request(url, 'DELETE', s.workspace.slug);
  else await s.connection.request(url + '/archive', 'PATCH', s.workspace.slug, { archived: true });
}
