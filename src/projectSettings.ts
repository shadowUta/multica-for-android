import { AuthError, object } from './auth.ts';
import type { Method } from './auth.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, requiredString, rows, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';

export type ProjectScope = { workspace: WorkspaceScope; connection: WorkspaceConnection; userId: string };
export type ProjectFields = {
  title: string; description: string; status: string; priority: string; startDate: string; dueDate: string;
  visibility: string; leadType: string; leadId: string;
};
export type ProjectSettings = ProjectFields & {
  id: string; workspaceId: string; creatorId: string; creatorType: string; updatedAt: string; archivedAt: string;
  canEdit: boolean; canManageAccess: boolean;
};
export const projectStatuses: Record<string, string> = {
  planned: '已计划', in_progress: '进行中', paused: '已暂停', completed: '已完成', cancelled: '已取消',
};
export const projectPriorities: Record<string, string> = { none: '无优先级', urgent: '紧急', high: '高', medium: '中', low: '低' };
export const emptyProjectFields: ProjectFields = {
  title: '', description: '', status: 'planned', priority: 'none', startDate: '', dueDate: '',
  visibility: 'workspace', leadType: '', leadId: '',
};
export class ProjectWriteUncertain extends Error {}
export class ProjectFeatureUnavailable extends AuthError {
  constructor() { super('forbidden'); }
}
export const fieldKeys = Object.keys(emptyProjectFields) as (keyof ProjectFields)[];
const wire = { title: 'title', description: 'description', status: 'status', priority: 'priority',
  startDate: 'start_date', dueDate: 'due_date', visibility: 'visibility', leadType: 'lead_type', leadId: 'lead_id' };
const locks = new Set<string>();

export function checkProjectScope(current: () => boolean) { if (!current()) throw new AuthError('sessionChange'); }
export function explicitProjectRejection(e: unknown) {
  // A session-generation change after the server accepted a request also
  // raises signedOut. Only a confirmed HTTP rejection can release that write.
  return e instanceof AuthError && (['forbidden', 'missing', 'conflict', 'rateLimit', 'request'].includes(e.kind) ||
    !!e.http && e.http.status >= 400 && e.http.status < 500);
}
export async function withProjectLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (locks.has(key)) throw new AuthError('conflict');
  locks.add(key);
  try { return await fn(); } finally { locks.delete(key); }
}
function allowsWrites(role: string) { return ['owner', 'admin', 'member'].includes(role); }
export async function canCreateProject(s: ProjectScope) {
  return allowsWrites((await readPreviewMember(s.connection, s.workspace, s.userId)).role);
}
export async function requirePrivateProjects(s: ProjectScope) {
  const raw = object(await s.connection.request('/api/workspaces/' + pathId(s.workspace.id) + '/features', 'GET', s.workspace.slug));
  const state = object(object(raw.features).private_projects).state;
  if (state === 'locked') throw new ProjectFeatureUnavailable();
  if (state !== 'available') throw new AuthError('protocol');
}
export async function readProjectOptions(s: ProjectScope) {
  const viewer = await readPreviewMember(s.connection, s.workspace, s.userId);
  if (!allowsWrites(viewer.role)) return { canCreate: false, members: [], agents: [] };
  const members = [...viewer.names].map(([id, name]) => ({ id: pathId(id), name: name || id }));
  const result = rows(await s.connection.request('/api/agents', 'GET', s.workspace.slug));
  const agents = result.flatMap(row => {
    if (!row.workspace_id || row.archived_at) return [];
    assertWorkspace(row, s.workspace);
    return [{ id: pathId(row.id), name: requiredString(row.name) }];
  });
  return { canCreate: true, members, agents };
}
function nullable(value: unknown) {
  if (value == null) return '';
  if (typeof value !== 'string') throw new AuthError('protocol');
  return value;
}
export async function readProjectSettings(s: ProjectScope, id: string): Promise<ProjectSettings> {
  const url = '/api/projects/' + pathId(id);
  const [raw, viewer] = await Promise.all([
    s.connection.request(url, 'GET', s.workspace.slug),
    readPreviewMember(s.connection, s.workspace, s.userId),
  ]);
  const row = object(raw);
  assertWorkspace(row, s.workspace);
  if (id !== row.id || !['workspace', 'private'].includes(String(row.visibility)) ||
      !Object.hasOwn(row, 'archived_at')) throw new AuthError('protocol');
  const canEdit = allowsWrites(viewer.role);
  let canManageAccess = ['owner', 'admin'].includes(viewer.role);
  if (row.visibility === 'private' && canEdit && !canManageAccess) {
    const access = object(await s.connection.request(url + '/members', 'GET', s.workspace.slug));
    const memberRows = rows(access.members);
    if (memberRows.some(m => m.project_id !== id)) throw new AuthError('protocol');
    if (!memberRows.some(m => m.user_id === s.userId)) throw new AuthError('forbidden');
    canManageAccess = access.manager_id === s.userId;
  }
  return {
    id, workspaceId: s.workspace.id, creatorId: nullable(row.creator_id), creatorType: nullable(row.creator_type),
    updatedAt: requiredString(row.updated_at), archivedAt: nullable(row.archived_at),
    title: requiredString(row.title), description: nullable(row.description), status: requiredString(row.status),
    priority: requiredString(row.priority), visibility: requiredString(row.visibility), leadId: nullable(row.lead_id),
    leadType: nullable(row.lead_type), startDate: nullable(row.start_date), dueDate: nullable(row.due_date),
    canEdit, canManageAccess,
  };
}

function calendarDay(day: string) {
  if (!day) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === day;
}
export function checkedProjectFields(fields: ProjectFields, changed: (keyof ProjectFields)[] = fieldKeys) {
  const next = { ...fields };
  for (const key of changed) {
    if (typeof next[key] !== 'string' || next[key].includes('\0')) throw new AuthError('request');
  }
  if (changed.includes('title')) {
    next.title = next.title.trim();
    if (!next.title) throw new AuthError('request');
  }
  if (changed.includes('status') && !Object.hasOwn(projectStatuses, next.status) ||
      changed.includes('priority') && !Object.hasOwn(projectPriorities, next.priority) ||
      changed.includes('visibility') && !['workspace', 'private'].includes(next.visibility) ||
      changed.includes('startDate') && !calendarDay(next.startDate) ||
      changed.includes('dueDate') && !calendarDay(next.dueDate)) throw new AuthError('request');
  if (changed.includes('leadType') || changed.includes('leadId')) {
    if (next.leadType || next.leadId) {
      if (!['member', 'agent'].includes(next.leadType) || !/^[a-zA-Z0-9_-]+$/.test(next.leadId)) throw new AuthError('request');
    }
  }
  return next;
}
export function projectPayload(fields: ProjectFields, keys: (keyof ProjectFields)[]) {
  return Object.fromEntries(keys.map(key => [wire[key], fields[key] || null]));
}
export async function verifyProjectLead(s: ProjectScope, fields: ProjectFields) {
  const options = await readProjectOptions(s);
  if (!options.canCreate) throw new AuthError('forbidden');
  if (!fields.leadId) return;
  const candidates = fields.leadType === 'member' ? options.members : options.agents;
  if (!candidates.some(item => item.id === fields.leadId)) throw new AuthError('request');
}
function checkBase(s: ProjectScope, before: ProjectSettings, base: ProjectSettings) {
  if (base.workspaceId !== s.workspace.id || before.id !== base.id) throw new AuthError('protocol');
  if (before.updatedAt !== base.updatedAt || before.archivedAt !== base.archivedAt ||
      fieldKeys.some(key => before[key] !== base[key])) throw new AuthError('conflict');
}
async function writeAndRead(s: ProjectScope, id: string, url: string, method: Method, body: object | undefined,
  current: () => boolean, matches: (item: ProjectSettings) => boolean) {
  checkProjectScope(current);
  try {
    const raw = object(await s.connection.request(url, method, s.workspace.slug, body));
    assertWorkspace(raw, s.workspace);
    if (raw.id !== id) throw new AuthError('protocol');
  } catch (e) { if (explicitProjectRejection(e)) throw e; }
  checkProjectScope(current);
  try {
    const fresh = await readProjectSettings(s, id);
    checkProjectScope(current);
    if (matches(fresh)) return fresh;
  } catch (e) {
    if (e instanceof AuthError && ['forbidden', 'missing', 'signedOut', 'sessionChange'].includes(e.kind)) throw e;
  }
  throw new ProjectWriteUncertain();
}

export async function updateManagedProject(s: ProjectScope, base: ProjectSettings, changes: Partial<ProjectFields>, current: () => boolean) {
  const keys = fieldKeys.filter(key => Object.hasOwn(changes, key) && changes[key] !== base[key]);
  const next = checkedProjectFields({ ...base, ...changes }, keys);
  const leadChanged = keys.includes('leadId') || keys.includes('leadType');
  return withProjectLock(JSON.stringify([s.workspace.id, s.userId, base.id]), async () => {
    if (keys.includes('visibility') && next.visibility === 'private') await requirePrivateProjects(s);
    if (leadChanged && next.leadId) await verifyProjectLead(s, next);
    const before = await readProjectSettings(s, base.id);
    checkProjectScope(current);
    if (!before.canEdit || (keys.includes('visibility') || leadChanged && before.visibility === 'private') && !before.canManageAccess) {
      throw new AuthError('forbidden');
    }
    checkBase(s, before, base);
    if (before.archivedAt) throw new AuthError('conflict');
    if (keys.every(key => next[key] === before[key])) return before;
    return writeAndRead(s, base.id, '/api/projects/' + base.id, 'PUT', projectPayload(next, keys), current,
      project => keys.every(key => next[key] === project[key]));
  });
}
export async function setProjectArchived(s: ProjectScope, base: ProjectSettings, archived: boolean, current: () => boolean) {
  return withProjectLock(JSON.stringify([s.workspace.id, s.userId, base.id]), async () => {
    const before = await readProjectSettings(s, base.id);
    checkProjectScope(current);
    if (!before.canEdit) throw new AuthError('forbidden');
    checkBase(s, before, base);
    if (!!before.archivedAt === archived) return before;
    const url = '/api/projects/' + base.id + (archived ? '/archive' : '/restore');
    return writeAndRead(s, base.id, url, 'POST', undefined, current, project => !!project.archivedAt === archived);
  });
}

