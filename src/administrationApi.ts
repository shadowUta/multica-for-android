import { AuthError, object, type Method } from './auth.ts';
import { assertWorkspace, pathId, readAgent, requiredString, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type AdminScope = { workspace: Workspace; connection: WorkspaceConnection; userId: string };
export type Role = 'owner' | 'admin' | 'member' | 'guest';
export const roleNames: Record<Role, string> = { owner: '所有者', admin: '管理员', member: '成员', guest: '访客' };
export const isAdmin = (role: string) => role === 'owner' || role === 'admin';
export const manages = (role: string, creator: string, userId: string) =>
  isAdmin(role) || (role === 'member' && creator === userId);
export const workspaceRoute = (s: AdminScope) => '/api/workspaces/' + pathId(s.workspace.id);
export function adminRequest(s: AdminScope, route: string, method: Method = 'GET', body?: object) {
  return s.connection.request(route, method, s.workspace.slug, body);
}

function scoped(s: AdminScope, value: unknown) {
  const row = object(value);
  assertWorkspace(row, s.workspace);
  return { row, id: pathId(row.id) };
}

export async function members(s: AdminScope) {
  return rows(await adminRequest(s, workspaceRoute(s) + '/members')).map(value => {
    const { row, id } = scoped(s, value);
    const role = requiredString(row.role);
    if (!(Object.hasOwn(roleNames, role))) throw new AuthError('protocol');
    return { id, user: pathId(row.user_id), name: textField(row.name) || textField(row.email) || String(row.user_id),
      email: textField(row.email), joined: textField(row.created_at),
      role: role as Role, projects: Array.isArray(row.project_ids) ? row.project_ids.map(pathId) : [] };
  });
}

export function memberRole(list: Awaited<ReturnType<typeof members>>, user: string): Role {
  const matches = list.filter(m => m.user === user);
  if (matches.length !== 1) throw new AuthError('forbidden');
  return matches[0].role;
}

export async function invitations(s: AdminScope) {
  return rows(await adminRequest(s, workspaceRoute(s) + '/invitations')).map(value => {
    const { row, id } = scoped(s, value);
    return { id, email: requiredString(row.invitee_email), role: textField(row.role) };
  });
}

export type CatalogKind = 'squads' | 'skills';
export function catalogItem(s: AdminScope, kind: CatalogKind, value: unknown) {
  const { row, id } = scoped(s, value);
  return { id, name: requiredString(row.name), description: textField(row.description),
    creator: textField(kind === 'skills' ? row.created_by : row.creator_id),
    content: textField(kind === 'skills' ? row.content : row.instructions),
    leader: textField(row.leader_id), mode: textField(row.handoff_mode), archived: !!row.archived_at,
    revision: typeof row.revision === 'number' && Number.isSafeInteger(row.revision) && row.revision > 0 ? row.revision : undefined };
}
export type CatalogItem = ReturnType<typeof catalogItem>;
export async function catalog(s: AdminScope, kind: CatalogKind) {
  return rows(await adminRequest(s, '/api/' + kind)).map(row => catalogItem(s, kind, row));
}
export async function detail(s: AdminScope, kind: CatalogKind, id: string) {
  const raw = object(await adminRequest(s, '/api/' + kind + '/' + pathId(id)));
  const result = catalogItem(s, kind, raw);
  if (result.id !== id || (kind === 'skills' && (!result.revision || typeof raw.content !== 'string'))) throw new AuthError('protocol');
  return result;
}
export async function squadRoster(s: AdminScope, id: string) {
  return rows(await adminRequest(s, '/api/squads/' + pathId(id) + '/members')).map((row): { type: 'agent' | 'member'; member: string; role: string } => {
    if (row.squad_id !== id || (row.member_type !== 'agent' && row.member_type !== 'member')) throw new AuthError('protocol');
    return { type: row.member_type, member: pathId(row.member_id), role: textField(row.role) };
  });
}
export async function agentChoices(s: AdminScope) {
  return rows(await adminRequest(s, '/api/agents')).filter(r => !r.archived_at).map(value => {
    const { row, id } = scoped(s, value);
    return { id, name: requiredString(row.name), callable: readAgent(row, s.workspace, s.userId).callable };
  });
}

export function validatedSkillBody(item: CatalogItem | undefined, name: string, description: string, content: string) {
  if (!name.trim()) throw new AuthError('request');
  if (item && !item.revision) throw new AuthError('protocol');
  return { name: name.trim(), description, content, ...(item ? { base_revision: item.revision } : {}) };
}

export async function codeConnections(s: AdminScope, kind: 'github' | 'vcs') {
  const github = kind === 'github';
  const data = object(await adminRequest(s, workspaceRoute(s) + (github ? '/github/installations' : '/vcs/connections')));
  return { available: github || data.available === true, configured: data.configured === true,
    manage: data.can_manage === true, repositories: github && data.repository_browse_configured === true,
    entries: rows(github ? data.installations : data.connections).map(value => {
      const { row, id } = scoped(s, value);
      return { id, account: textField(row.account_login) || id, provider: github ? 'GitHub' : requiredString(row.provider),
        instance: textField(row.instance_url), webhook: textField(row.webhook_url) || textField(row.webhook_path) };
    }) };
}
export async function githubInstallUrl(s: AdminScope) {
  const row = object(await adminRequest(s, workspaceRoute(s) + '/github/connect'));
  if (row.configured !== true) throw new AuthError('missing');
  const url = new URL(requiredString(row.url));
  if (url.origin !== 'https://github.com' || url.username || url.password ||
      !/^\/apps\/[a-zA-Z0-9_-]+\/installations\/new$/.test(url.pathname) || !url.searchParams.get('state')) throw new AuthError('protocol');
  return url.href;
}

export function vcsSecret(s: AdminScope, value: unknown, expectedId?: string) {
  const { row, id } = scoped(s, value);
  if (expectedId && expectedId !== id) throw new AuthError('protocol');
  return { secret: requiredString(row.webhook_secret), endpoint: textField(row.webhook_url) || requiredString(row.webhook_path) };
}
