import { AuthError, object } from './auth.ts';
import { adminRequest, isAdmin, type AdminScope } from './administrationApi.ts';
import { readProject } from './projects.ts';
import { checkProjectScope } from './projectSettings.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export const projectRoute = (id: string) => '/api/projects/' + pathId(id);
export function count(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new AuthError('protocol');
  return value;
}
export async function projectRights(s: AdminScope, id: string) {
  const [raw, viewer] = await Promise.all([adminRequest(s, projectRoute(id)), readPreviewMember(s.connection, s.workspace, s.userId)]);
  const row = object(raw);
  const project = readProject(row, s.workspace);
  if (project.id !== id) throw new AuthError('protocol');
  const admin = isAdmin(viewer.role);
  const editor = admin || viewer.role === 'member';
  let canDelete = admin || editor && row.creator_type === 'member' && row.creator_id === s.userId;
  if (editor && !canDelete && row.creator_type === 'agent' && row.creator_id) {
    try {
      const agent = object(await adminRequest(s, '/api/agents/' + pathId(row.creator_id)));
      assertWorkspace(agent, s.workspace);
      if (agent.id !== row.creator_id) throw new AuthError('protocol');
      canDelete = agent.owner_id === s.userId;
    } catch (error) {
      if (!(error instanceof AuthError && ['missing', 'forbidden'].includes(error.kind))) throw error;
    }
  }
  return {project, role: viewer.role, canDelete, canEditResources: editor,
    canSwitchWorkflow: admin || editor && project.leadType === 'member' && project.leadId === s.userId};
}
export type ProjectRights = Awaited<ReturnType<typeof projectRights>>;
export async function deleteProjectPermanently(s: AdminScope, base: ProjectRights['project'], confirmation: string, live: () => boolean) {
  const {project, canDelete} = await projectRights(s, base.id);
  if (!canDelete) throw new AuthError('forbidden');
  if (confirmation !== project.title || base.title !== project.title || project.updatedAt !== base.updatedAt ||
      project.issueCount !== base.issueCount || project.private !== base.private || project.archivedAt !== base.archivedAt) throw new AuthError('conflict');
  checkProjectScope(live);
  await adminRequest(s, projectRoute(project.id), 'DELETE');
}
export async function readProjectActivity(s: AdminScope, id: string, before = '') {
  const data = object(await adminRequest(s, projectRoute(id) + '/activity' + (before ? '?before=' + encodeURIComponent(before) : '')));
  const entries = rows(data.entries).map(r => ({
    id: pathId(r.id), issueId: pathId(r.issue_id), title: requiredString(r.issue_title), identifier: requiredString(r.issue_identifier),
    action: requiredString(r.action), at: requiredString(r.created_at), actorId: textField(r.actor_id), actorType: textField(r.actor_type),
    from: textField(object(r.details ?? {}).from), to: textField(object(r.details ?? {}).to),
  }));
  const next = data.next_cursor === null ? '' : requiredString(data.next_cursor);
  if (next && (!entries.length || next === before)) throw new AuthError('protocol');
  return {entries, next};
}
export async function readProjectProgress(s: AdminScope, id: string) {
  const data = object(await adminRequest(s, projectRoute(id) + '/progress'));
  const raw = object(data.progress);
  const totals = (r: Record<string, unknown>) => ({scope: count(r.scope), completed: count(r.completed), started: count(r.started)});
  const forecast = data.forecast == null ? undefined : object(data.forecast);
  if (forecast && (typeof forecast.weekly_velocity !== 'number' || !Number.isFinite(forecast.weekly_velocity))) throw new AuthError('protocol');
  return { ...totals(raw), unstarted: count(raw.unstarted), cancelled: count(raw.cancelled), percent: count(raw.percent),
    history: rows(data.history).map(r => ({...totals(r), date: requiredString(r.date)})),
    forecast: forecast && {date: requiredString(forecast.completion_date), velocity: Number(forecast.weekly_velocity)} };
}
function subscription(raw: unknown) {
  const value = object(raw).subscribed;
  if (typeof value !== 'boolean') throw new AuthError('protocol');
  return value;
}
export async function readProjectSubscription(s: AdminScope, id: string) {
  return subscription(await adminRequest(s, projectRoute(id) + '/subscription'));
}
export async function changeProjectSubscription(s: AdminScope, id: string, subscribed: boolean, live: () => boolean) {
  if (await readProjectSubscription(s, id) === subscribed) return;
  checkProjectScope(live);
  const raw = await adminRequest(s, projectRoute(id) + '/subscription', subscribed ? 'PUT' : 'DELETE');
  if (subscription(raw) !== subscribed) throw new AuthError('protocol');
}
export async function isProjectRecoveryOwner(s: AdminScope) {
  return (await readPreviewMember(s.connection, s.workspace, s.userId)).role === 'owner';
}
export async function listOwnerProjects(s: AdminScope) {
  if (!await isProjectRecoveryOwner(s)) throw new AuthError('forbidden');
  const data = object(await adminRequest(s, '/api/projects/private'));
  const projects = rows(data.projects).map(row => {
    const members = rows(row.members).map(m => ({id: pathId(m.user_id), name: textField(m.name) || textField(m.email) || '成员'}));
    if (row.is_member !== members.some(m => m.id === s.userId)) throw new AuthError('protocol');
    return {id: pathId(row.id), title: requiredString(row.title), archived: !!row.archived_at, joined: row.is_member === true, members};
  });
  if (projects.length !== count(data.total)) throw new AuthError('protocol');
  return projects;
}
export async function joinOwnerProject(s: AdminScope, base: Awaited<ReturnType<typeof listOwnerProjects>>[number], live: () => boolean) {
  const item = (await listOwnerProjects(s)).find(p => p.id === base.id);
  if (!item) throw new AuthError('missing');
  if (item.title !== base.title || item.archived !== base.archived) throw new AuthError('conflict');
  if (item.joined) return;
  checkProjectScope(live);
  const row = readProject(object(await adminRequest(s, projectRoute(item.id) + '/join', 'POST')), s.workspace);
  if (row.id !== item.id || !row.private) throw new AuthError('protocol');
  const verified = (await listOwnerProjects(s)).find(p => p.id === base.id);
  if (!verified?.joined) throw new AuthError('conflict');
}
