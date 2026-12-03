import { AuthError, object } from './auth.ts';
import { adminRequest, type AdminScope } from './administrationApi.ts';
import { checkedMcpName, listMcpBindings, readMcpAgentRecord, requireCurrent, type McpConfig } from './workspaceMcpApi.ts';
import { assertWorkspace, pathId, readRuntime, requiredString, rows, textField } from './workspaces.ts';

type Container = 'mcpServers' | 'mcp';
export type PrivateMcpServer = { container: Container; name: string; transport: string; enabled: boolean };
const containers: Container[] = ['mcpServers', 'mcp'];
function transport(entry: McpConfig) {
  if (typeof entry.type === 'string' && entry.type) return entry.type;
  return entry.command ? 'stdio' : entry.url ? 'http' : 'unknown';
}
function document(value: unknown) {
  const doc = value == null ? {} : object(value);
  for (const key of containers) if (doc[key] != null) object(doc[key]);
  return doc;
}
function privateServers(doc: McpConfig) {
  const result: PrivateMcpServer[] = [];
  const seen = new Set<string>();
  for (const container of containers) {
    for (const [name, raw] of Object.entries(object(doc[container] ?? {}))) {
      if (seen.has(name) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      seen.add(name);
      const entry = object(raw);
      result.push({ name, container, transport: transport(entry), enabled: entry.enabled !== false && entry.disabled !== true });
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
export async function readAgentMcp(scope: AdminScope, id: string) {
  const { row, canEdit } = await readMcpAgentRecord(scope, id);
  const bindings = await listMcpBindings(scope, id);
  const redacted = !canEdit || row.mcp_config_redacted === true || !Object.hasOwn(row, 'mcp_config');
  const own = redacted ? [] : privateServers(document(row.mcp_config));
  return { name: requiredString(row.name), canEdit, bindings, redacted, own, updated: requiredString(row.updated_at),
    runtimeId: row.runtime_bound === true && row.runtime_id ? pathId(row.runtime_id) : '' };
}
async function editableAgent(scope: AdminScope, id: string) {
  const { row, canEdit } = await readMcpAgentRecord(scope, id);
  if (!canEdit || row.mcp_config_redacted === true || !Object.hasOwn(row, 'mcp_config')) throw new AuthError('forbidden');
  return { doc: document(row.mcp_config), updated: requiredString(row.updated_at) };
}
function existing(doc: McpConfig, base: PrivateMcpServer) {
  const group = object(doc[base.container] ?? {});
  if (!Object.hasOwn(group, base.name)) throw new AuthError('conflict');
  return object(group[base.name]);
}
// Only the private editor receives the credential-bearing entry. Inventory
// and runtime views receive projections of the authenticated API response.
export async function readPrivateMcpConfig(scope: AdminScope, agentId: string, base: PrivateMcpServer) {
  const { doc } = await editableAgent(scope, agentId);
  return existing(doc, base);
}
export type PrivateMcpChange = { type: 'create'; name: string; config: McpConfig } |
  { type: 'replace'; base: PrivateMcpServer; previous: McpConfig; config: McpConfig } |
  { type: 'rename'; base: PrivateMcpServer; name: string } |
  { type: 'delete' | 'enable' | 'disable'; base: PrivateMcpServer };

function equalValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const first = a as Record<string,unknown>, second = b as Record<string,unknown>;
  return Object.keys(first).length === Object.keys(second).length &&
    Object.keys(first).every(key => Object.hasOwn(second, key) && equalValue(first[key], second[key]));
}
export async function changePrivateMcp(scope: AdminScope, id: string, change: PrivateMcpChange, live: () => boolean) {
  const { doc } = await editableAgent(scope, id);
  const base = 'base' in change ? change.base : undefined;
  const container = base?.container ?? 'mcpServers';
  const prior = base ? existing(doc, base) : undefined;
  const name = 'name' in change ? checkedMcpName(change.name) : change.base.name;
  if ((!base || name !== base.name) && containers.some(key => Object.hasOwn(object(doc[key] ?? {}), name))) throw new AuthError('conflict');
  if (change.type === 'replace' && !equalValue(prior, change.previous)) throw new AuthError('conflict');
  if (base && prior && (prior.enabled !== false && prior.disabled !== true) !== base.enabled) throw new AuthError('conflict');
  const entries = { ...object(doc[container] ?? {}) };
  if (base) delete entries[base.name];
  if (change.type !== 'delete') {
    let config: McpConfig;
    if ('config' in change) config = object(change.config);
    else if (change.type === 'rename') config = prior!;
    else {
      config = { ...prior, enabled: change.type === 'enable' };
      if (Object.hasOwn(config, 'disabled')) config.disabled = change.type === 'disable';
    }
    if (!Object.keys(config).length) throw new AuthError('request');
    // defineProperty also handles valid legacy names such as __proto__.
    Object.defineProperty(entries, name, { enumerable: true, configurable: true, writable: true, value: config });
  }
  const next = { ...doc, [container]: entries };
  if (!Object.keys(entries).length) delete next[container];
  requireCurrent(live);
  const result = object(await adminRequest(scope, '/api/agents/' + pathId(id), 'PUT', {
    mcp_config: Object.keys(next).length ? next : null,
  }));
  assertWorkspace(result, scope.workspace);
  if (result.id !== id || result.mcp_config_redacted || !Object.hasOwn(result, 'mcp_config') ||
      !equalValue(document(result.mcp_config), next)) throw new AuthError('protocol');
}

export async function readRuntimeInventory(scope: AdminScope, id: string, live: () => boolean,
  pause = () => new Promise<void>(done => setTimeout(done, 500))) {
  const { row } = await readMcpAgentRecord(scope, id);
  if (!row.runtime_bound || !row.runtime_id) return { state: 'unbound' as const };
  const runtimeId = pathId(row.runtime_id);
  const raw = rows(await adminRequest(scope, '/api/runtimes')).find(rt => rt.id === runtimeId);
  if (!raw) return { state: 'inaccessible' as const };
  const runtime = readRuntime(raw, scope.workspace, scope.userId);
  if (!runtime.selectable) return { state: 'inaccessible' as const };
  if (raw.runtime_mode !== 'local') return { state: 'remote' as const };
  if (runtime.status !== 'online') return { state: 'offline' as const };
  const path = '/api/runtimes/' + runtimeId + '/local-skills';
  requireCurrent(live);
  let job = object(await adminRequest(scope, path, 'POST'));
  const jobId = pathId(job.id), deadline = Date.now() + 30_000;
  while (true) {
    requireCurrent(live);
    if (job.id !== jobId || job.runtime_id !== runtimeId) throw new AuthError('protocol');
    if (job.status === 'completed') break;
    if (!['pending', 'running'].includes(String(job.status)) || Date.now() >= deadline) throw new AuthError('server');
    await pause();
    requireCurrent(live);
    job = object(await adminRequest(scope, path + '/' + jobId));
  }
  const confirmed = await readMcpAgentRecord(scope, id);
  requireCurrent(live);
  if (!confirmed.row.runtime_bound || confirmed.row.runtime_id !== runtimeId) throw new AuthError('conflict');
  return {state:'ready' as const,job,agent:confirmed.row,runtimeId,provider:textField(raw.provider)};
}
type RuntimeMcp = { name: string; transport: string; source: string; enabled: boolean };
export async function readRuntimeMcp(scope:AdminScope,id:string,live:()=>boolean,pause?:()=>Promise<void>) {
  const inventory=await readRuntimeInventory(scope,id,live,pause);
  if(inventory.state!=='ready') return {state:inventory.state,servers:[]};
  const job=inventory.job;
  if (job.mcp_supported !== true) return { state: 'unsupported' as const, servers: [] };
  const servers: RuntimeMcp[] = rows(job.mcp_servers ?? []).map(item => {
    if (typeof item.enabled !== 'boolean') throw new AuthError('protocol');
    return { name: requiredString(item.name), enabled: item.enabled, transport: textField(item.transport), source: textField(item.source) };
  });
  return { state: 'ready' as const, servers };
}
