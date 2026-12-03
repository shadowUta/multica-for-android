import { AuthError, object } from './auth.ts';
import { adminRequest, isAdmin, workspaceRoute, type AdminScope } from './administrationApi.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, requiredString, rows } from './workspaces.ts';

export type McpConfig = Record<string, unknown>;
export type McpServer = { id: string; name: string; transport: string; updated: string; count?: number; enabled?: boolean };
export type McpLibraryChange = { type: 'create'; name: string; config: McpConfig } |
  { type: 'rename'; base: McpServer; name: string } | { type: 'replace'; base: McpServer; config: McpConfig } |
  { type: 'delete'; base: McpServer };
export function requireCurrent(live: () => boolean) { if (!live()) throw new AuthError('sessionChange'); }
export function checkedMcpName(raw: string) {
  const name = raw.trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new AuthError('request');
  return name;
}
export function parseMcpEntry(raw: string): McpConfig {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new AuthError('request'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) throw new AuthError('request');
  return value as McpConfig;
}
export async function mcpRole(scope: AdminScope) {
  const { role } = await readPreviewMember(scope.connection, scope.workspace, scope.userId);
  if (!['owner', 'admin', 'member'].includes(role)) throw new AuthError('forbidden');
  return role;
}
const libraryPath = (scope: AdminScope) => workspaceRoute(scope) + '/mcp-servers';
function summary(scope: AdminScope, row: Record<string, unknown>): McpServer {
  assertWorkspace(row, scope.workspace);
  return { id: pathId(row.id), name: requiredString(row.name), transport: requiredString(row.transport),
    updated: requiredString(row.updated_at) };
}
async function readLibrary(scope: AdminScope) {
  return rows(await adminRequest(scope, libraryPath(scope))).map(row => {
    if (!Number.isSafeInteger(row.agent_count) || Number(row.agent_count) < 0) throw new AuthError('protocol');
    return { ...summary(scope, row), count: Number(row.agent_count) };
  });
}
export async function readMcpDirectory(scope: AdminScope) {
  const role = await mcpRole(scope);
  const [servers, raw] = await Promise.all([readLibrary(scope), adminRequest(scope, '/api/agents')]);
  const agents = rows(raw).flatMap(row => {
    if (!row.workspace_id || row.archived_at) return [];
    assertWorkspace(row, scope.workspace);
    return [{ id: pathId(row.id), name: requiredString(row.name) }];
  });
  return { canManage: isAdmin(role), servers, agents };
}
export async function changeMcpLibrary(scope: AdminScope, change: McpLibraryChange, live: () => boolean) {
  const role = await mcpRole(scope);
  if (!isAdmin(role)) throw new AuthError('forbidden');
  const library = await readLibrary(scope);
  let path = libraryPath(scope);
  if ('base' in change) {
    const current = library.find(item => item.id === change.base.id);
    if (!current) throw new AuthError('missing');
    if (current.updated !== change.base.updated || current.name !== change.base.name || current.transport !== change.base.transport ||
        change.type === 'delete' && current.count !== change.base.count) throw new AuthError('conflict');
    path += '/' + pathId(current.id);
  }
  const body: { name?: string; config?: McpConfig } = {};
  if ('name' in change) {
    body.name = checkedMcpName(change.name);
    if (library.some(s => s.name === body.name && (change.type === 'create' || s.id !== change.base.id))) throw new AuthError('conflict');
  }
  if ('config' in change) {
    if (!change.config || Array.isArray(change.config) || !Object.keys(change.config).length) throw new AuthError('request');
    body.config = change.config;
  }
  requireCurrent(live);
  if (change.type === 'delete') { await adminRequest(scope, path, 'DELETE'); return; }
  const row = summary(scope, object(await adminRequest(scope, path, change.type === 'create' ? 'POST' : 'PUT', body)));
  if ('base' in change && row.id !== change.base.id || body.name !== undefined && row.name !== body.name) throw new AuthError('protocol');
}
export async function readMcpAgentRecord(scope: AdminScope, agentId: string) {
  const role = await mcpRole(scope);
  const row = object(await adminRequest(scope, '/api/agents/' + pathId(agentId)));
  assertWorkspace(row, scope.workspace);
  if (row.id !== agentId) throw new AuthError('protocol');
  if (row.archived_at) throw new AuthError('missing');
  return { row, canEdit: isAdmin(role) || row.owner_id === scope.userId };
}
function bindingList(scope: AdminScope, raw: unknown) {
  return rows(raw).map(row => {
    if (typeof row.enabled !== 'boolean') throw new AuthError('protocol');
    return { ...summary(scope, row), enabled: row.enabled };
  });
}
const bindingPath = (id: string) => '/api/agents/' + pathId(id) + '/mcp-servers';
export async function listMcpBindings(scope: AdminScope, agentId: string) {
  return bindingList(scope, await adminRequest(scope, bindingPath(agentId)));
}
export async function changeMcpBinding(scope: AdminScope, agentId: string, base: McpServer,
  action: 'add' | 'remove' | 'enable' | 'disable', live: () => boolean) {
  const { canEdit } = await readMcpAgentRecord(scope, agentId);
  if (!canEdit) throw new AuthError('forbidden');
  const [library, bindings] = await Promise.all([readLibrary(scope), listMcpBindings(scope, agentId)]);
  const entry = library.find(s => s.id === base.id);
  if (!entry) throw new AuthError('missing');
  if (entry.name !== base.name || entry.updated !== base.updated) throw new AuthError('conflict');
  const prior = bindings.find(s => s.id === base.id);
  if (action === 'add' ? !!prior : !prior || prior.enabled !== base.enabled) throw new AuthError('conflict');
  const path = bindingPath(agentId), scoped = path + '/' + pathId(base.id);
  requireCurrent(live);
  const result = action === 'add' ? await adminRequest(scope, path, 'POST', { server_id: base.id })
    : action === 'remove' ? await adminRequest(scope, scoped, 'DELETE')
      : await adminRequest(scope, scoped + '/enabled', 'PUT', { enabled: action === 'enable' });
  const saved = bindingList(scope, result).find(s => s.id === base.id);
  if (action === 'remove' ? !!saved : saved?.enabled !== (action !== 'disable')) throw new AuthError('protocol');
}
