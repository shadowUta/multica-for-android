import { AuthError, object } from './auth.ts';
import type { BuilderDraft } from './agentBuilderProtocol.ts';
import { effortModel, readAgentModelCatalog, supportsServiceTier } from './agentModelCatalog.ts';
import { qoderCatalog } from './agentProviderConfig.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId, readRuntime, requiredString, rows, type WorkspaceScope, type WorkspaceConnection } from './workspaces.ts';

export type AgentSettingsScope = { workspace: WorkspaceScope; connection: WorkspaceConnection; userId: string };
export type AgentSettingsFields = {
  name: string; description: string; instructions: string; model: string; runtimeId: string; maxConcurrentTasks: number; thinkingLevel: string;
};
export type AgentInvocationTarget = { type: 'workspace' | 'member' | 'team'; id: string };
export type AgentSettings = AgentSettingsFields & {
  id: string; workspaceId: string; ownerId: string; updatedAt: string; canEdit: boolean; archived: boolean; serviceTier: string;
  systemInstructions: string; visibility: string; permissionMode: 'private' | 'public_to'; invocationTargets: AgentInvocationTarget[]; qoderId?:string;
};
export type AgentCreationAttempt = { key: string; storage: SessionStorage; digest?: (text: string) => Promise<string> };
export class AgentWriteUncertain extends Error {}
const fieldNames = ['name', 'description', 'instructions', 'model', 'runtimeId', 'maxConcurrentTasks', 'thinkingLevel'] as const;
const wire = { name: 'name', description: 'description', instructions: 'instructions', model: 'model',
  runtimeId: 'runtime_id', maxConcurrentTasks: 'max_concurrent_tasks', thinkingLevel: 'thinking_level' };
const busy = new Set<string>();

function stringValue(value: unknown): string {
  if (typeof value !== 'string') throw new AuthError('protocol');
  return value;
}
function activeMember(role: string) { return ['member', 'admin', 'owner'].includes(role); }
async function role(s: AgentSettingsScope) {
  return (await readPreviewMember(s.connection, s.workspace, s.userId)).role;
}
export async function canCreateAgent(s: AgentSettingsScope) { return activeMember(await role(s)); }
async function requireMembership(s: AgentSettingsScope) {
  const viewer = await role(s);
  if (!activeMember(viewer)) throw new AuthError('forbidden');
  return viewer;
}
export async function listAgentRuntimes(s: AgentSettingsScope, agentOwnerId = s.userId) {
  await requireMembership(s);
  const result = rows(await s.connection.request('/api/runtimes', 'GET', s.workspace.slug));
  return result.flatMap(raw => {
    const runtime = readRuntime(raw, s.workspace, s.userId);
    if (!runtime.selectable) return [];
    if (raw.visibility === 'private' && agentOwnerId !== s.userId && !readRuntime(raw, s.workspace, agentOwnerId).selectable) return [];
    return [{ id: pathId(runtime.id), name: runtime.name, provider: requiredString(raw.provider) }];
  });
}
function parseAgent(raw: unknown, s: AgentSettingsScope, viewer: string) {
  const row = object(raw);
  assertWorkspace(row, s.workspace);
  const ownerId = row.owner_id == null ? '' : pathId(row.owner_id);
  const permissionMode = row.permission_mode;
  if (permissionMode !== 'private' && permissionMode !== 'public_to') throw new AuthError('protocol');
  const invocationTargets: AgentInvocationTarget[] = rows(row.invocation_targets).map(target => {
    const type = target.target_type;
    if (type !== 'workspace' && type !== 'member' && type !== 'team') throw new AuthError('protocol');
    const id = type === 'workspace' && target.target_id == null ? s.workspace.id : pathId(target.target_id);
    if (type === 'workspace' && id !== s.workspace.id) throw new AuthError('protocol');
    return { type, id };
  });
  const maxConcurrentTasks = row.max_concurrent_tasks;
  if (typeof maxConcurrentTasks !== 'number' || !Number.isSafeInteger(maxConcurrentTasks)) throw new AuthError('protocol');
  const archived = row.archived_at != null;
  const result: AgentSettings = {
    id: pathId(row.id), workspaceId: s.workspace.id, ownerId, updatedAt: requiredString(row.updated_at),
    name: requiredString(row.name), description: stringValue(row.description), instructions: stringValue(row.instructions),
    runtimeId: row.runtime_id ? pathId(row.runtime_id) : '', model: stringValue(row.model), maxConcurrentTasks, archived,
    thinkingLevel: stringValue(row.thinking_level ?? ''), serviceTier: stringValue(row.service_tier ?? ''),
    systemInstructions: stringValue(row.system_instructions ?? ''), visibility: requiredString(row.visibility),
    permissionMode, invocationTargets, canEdit: !archived && activeMember(viewer) && (ownerId === s.userId || ['owner', 'admin'].includes(viewer)),
    ...(row.runtime_config && typeof row.runtime_config==='object' && !Array.isArray(row.runtime_config) && typeof object(row.runtime_config).qoder_agent_id==='string' ?
      {qoderId:String(object(row.runtime_config).qoder_agent_id)} : {}),
  };
  return result;
}
async function getAgent(s: AgentSettingsScope, id: string, viewer: string) {
  const resource = parseAgent(await s.connection.request('/api/agents/' + pathId(id), 'GET', s.workspace.slug), s, viewer);
  if (resource.id !== id) throw new AuthError('protocol');
  return resource;
}
export async function readAgentSettings(s: AgentSettingsScope, id: string) {
  return getAgent(s, id, await requireMembership(s));
}

function checked(fields: AgentSettingsFields, changed: readonly (keyof AgentSettingsFields)[] = fieldNames) {
  const next = { ...fields };
  if (changed.includes('name')) next.name = next.name.trim();
  for (const key of changed) {
    const value = next[key];
    if (key === 'maxConcurrentTasks') {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 50) throw new AuthError('request');
    } else if (typeof value !== 'string' || value.includes('\0')) throw new AuthError('request');
  }
  if ((changed.includes('name') && !next.name) || (changed.includes('description') && [...next.description].length > 255) ||
      (changed.includes('runtimeId') && !/^[a-zA-Z0-9_-]+$/.test(next.runtimeId))) throw new AuthError('request');
  return next;
}
async function checkRuntime(s: AgentSettingsScope, id: string, agentOwnerId = s.userId) {
  const runtime = (await listAgentRuntimes(s, agentOwnerId)).find(item => item.id === id);
  if (!runtime) throw new AuthError('forbidden');
  return runtime;
}
async function validateModelOptions(s: AgentSettingsScope, next: AgentSettingsFields, provider: string, current: () => boolean,
  checkModel: boolean, serviceTier = '') {
  if ((!next.model && !next.thinkingLevel) || (!checkModel && !next.thinkingLevel && provider !== 'zcode')) return false;
  const catalog = await readAgentModelCatalog(s, next.runtimeId, current);
  if ((checkModel && !!next.model && !catalog.models.some(model => model.id === next.model)) ||
      (!catalog.supported && !!next.thinkingLevel)) throw new AuthError('request');
  const selected = effortModel(catalog, provider, next.model);
  if (next.thinkingLevel && !selected?.levels.some(level => level.value === next.thinkingLevel)) throw new AuthError('request');
  if (!next.thinkingLevel && provider === 'zcode' && selected?.levels.length) throw new AuthError('request');
  return !!serviceTier && !!next.model && !!selected && !supportsServiceTier(catalog, selected, serviceTier);
}
function ensureCurrent(current: () => boolean) { if (!current()) throw new AuthError('sessionChange'); }
function explicitRejection(e: unknown) {
  return e instanceof AuthError && (['forbidden', 'missing', 'signedOut', 'conflict', 'rateLimit', 'request'].includes(e.kind) ||
    !!e.http && e.http.status >= 400 && e.http.status < 500);
}
function accessFailure(e: unknown) {
  return e instanceof AuthError && ['forbidden', 'missing', 'signedOut', 'sessionChange'].includes(e.kind);
}

export async function saveAgentSettings(s: AgentSettingsScope, base: AgentSettings, edits: Partial<AgentSettingsFields>, current: () => boolean, qoderId?:string) {
  if (base.workspaceId !== s.workspace.id) throw new AuthError('protocol');
  const keys = fieldNames.filter(key => Object.hasOwn(edits, key) && edits[key] !== base[key]);
  const next = checked({ ...base, ...edits }, keys);
  const lock = JSON.stringify([s.workspace.id, s.userId, base.id]);
  if (busy.has(lock)) throw new AuthError('conflict');
  busy.add(lock);
  try {
    const modelChanged = keys.includes('model') || keys.includes('runtimeId');
    const hasSelection = modelChanged || keys.includes('thinkingLevel');
    let clearTier = false;
    let bindCloud = false;
    if (hasSelection) {
      const runtime = await checkRuntime(s, next.runtimeId, base.ownerId);
      if (runtime.provider==='qoder_cloud' && keys.includes('runtimeId')) {
        if (!qoderId || next.model || next.thinkingLevel || !(await qoderCatalog(s)).some(item=>item.id===qoderId)) throw new AuthError('request');
        bindCloud = true;
      }
      clearTier = await validateModelOptions(s, next, runtime.provider, current, modelChanged, modelChanged ? base.serviceTier : '');
    }
    const before = await readAgentSettings(s, base.id);
    if (!before.canEdit) throw new AuthError('forbidden');
    ensureCurrent(current);
    if (keys.every(key => before[key] === next[key]) && (!bindCloud || before.qoderId===qoderId)) return before;
    // This upstream exposes a timestamp but no conditional PUT. Compare a fresh
    // read, and send only changed fields so unrelated edits survive the write.
    if (before.updatedAt !== base.updatedAt || before.serviceTier !== base.serviceTier || fieldNames.some(key => before[key] !== base[key])) throw new AuthError('conflict');
    const body = Object.fromEntries(keys.map(key => [wire[key], next[key]]));
    if (bindCloud) Object.assign(body,{runtime_config:{qoder_agent_id:qoderId},service_tier:''});
    if (clearTier) body.service_tier = '';
    try {
      const raw = object(await s.connection.request('/api/agents/' + base.id, 'PUT', s.workspace.slug, body));
      assertWorkspace(raw, s.workspace);
      if (raw.id !== base.id) throw new AuthError('protocol');
    } catch (error) { if (explicitRejection(error)) throw error; }
    ensureCurrent(current);
    try {
      const fresh = await readAgentSettings(s, base.id);
      ensureCurrent(current);
      if (!keys.every(key => fresh[key] === next[key]) || ((clearTier || bindCloud) && fresh.serviceTier) || (bindCloud && fresh.qoderId!==qoderId)) throw new AgentWriteUncertain();
      return fresh;
    } catch (e) { if (accessFailure(e)) throw e; throw new AgentWriteUncertain(); }
  } finally { busy.delete(lock); }
}

type Pending = { key: string; user: string; workspace: string; name: string; fingerprint: string;
  extras?: string; explicitAvatar?: boolean; id?: string; qoder?:string };
async function pending(a: AgentCreationAttempt): Promise<Pending | null> {
  try {
    const raw = await a.storage.read();
    if (!raw) return null;
    const decoded: unknown = JSON.parse(raw);
    if (decoded === null) return null;
    const row = object(decoded);
    if (row.key !== a.key || typeof row.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.fingerprint)) throw new Error();
    if (row.extras !== undefined && (typeof row.extras !== 'string' || !/^[a-f0-9]{64}$/.test(row.extras))) throw new Error();
    if (row.qoder !== undefined && (typeof row.qoder!=='string'||!/^[a-f0-9]{64}$/.test(row.qoder))) throw new Error();
    return { key: a.key, user: pathId(row.user), workspace: pathId(row.workspace), name: requiredString(row.name),
      fingerprint: row.fingerprint, ...(row.extras && { extras: row.extras, explicitAvatar: row.explicitAvatar === true }),
      ...(typeof row.qoder==='string' && {qoder:row.qoder}),
      ...(row.id != null && { id: pathId(row.id) }) };
  } catch { throw new AuthError('storage'); }
}
async function store(a: AgentCreationAttempt, p: Pending | null) {
  try { await a.storage.write(JSON.stringify(p)); } catch { throw new AuthError('storage'); }
}
export async function readAgentCreation(a: AgentCreationAttempt) { return !!(await pending(a)); }
async function fingerprint(fields: AgentSettingsFields, a: AgentCreationAttempt, legacy = false) {
  const input = JSON.stringify(fieldNames.filter(key => !legacy || key !== 'thinkingLevel').map(key => fields[key]));
  return hash(input, a);
}
async function hash(input: string, a: AgentCreationAttempt) {
  if (a.digest) return a.digest(input);
  const { digestStringAsync, CryptoDigestAlgorithm } = await import('expo-crypto');
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, input);
}
function builderSettings(draft: BuilderDraft) {
  const targets = draft.permission_scope === 'members'
    ? [...draft.member_ids.map(id => ({ target_type: 'member', target_id: pathId(id) })),
       ...draft.team_ids.map(id => ({ target_type: 'team', target_id: pathId(id) }))]
    : draft.permission_scope === 'workspace' ? [{ target_type: 'workspace' }] : [];
  return { template: 'agent_builder', permission_mode: draft.permission_scope === 'private' ? 'private' : 'public_to',
    invocation_targets: targets, skill_ids: draft.skill_ids.map(pathId), conversation_starters: draft.conversation_starters,
    ...(draft.avatar_url && { avatar_url: draft.avatar_url }), ...(draft.service_tier && { service_tier: draft.service_tier }) };
}
function extrasKey(visibility: string, targets: string[], skills: string[], starters: unknown, avatar: unknown, tier: unknown) {
  return JSON.stringify([visibility, targets.sort(), skills.sort(), rows(starters ?? []).map(r => [r.label, r.prompt]), avatar || '', tier || '']);
}
async function byName(s: AgentSettingsScope, name: string) {
  const result = rows(await s.connection.request('/api/agents', 'GET', s.workspace.slug));
  const found = result.filter(row => { assertWorkspace(row, s.workspace); return row.name === name; });
  if (found.length > 1) throw new AuthError('protocol');
  return found.length ? pathId(found[0].id) : null;
}
async function resolveCreation(s: AgentSettingsScope, a: AgentCreationAttempt, p: Pending, current: () => boolean) {
  if (p.workspace !== s.workspace.id || p.user !== s.userId) throw new AuthError('storage');
  const viewer = await requireMembership(s);
  const id = p.id || await byName(s, p.name);
  if (!id) return null;
  const raw = object(await s.connection.request('/api/agents/' + pathId(id), 'GET', s.workspace.slug));
  const item = parseAgent(raw, s, viewer);
  if (item.id !== id) throw new AuthError('protocol');
  ensureCurrent(current);
  if (item.ownerId !== s.userId || item.archived || item.name !== p.name) return null;
  if (p.qoder && (!item.qoderId || await hash(item.qoderId,a)!==p.qoder)) return null;
  if (p.extras) {
    const targets = item.invocationTargets.map(t => t.type === 'workspace' ? 'workspace' : t.type + '/' + t.id);
    // A blank avatar asks the server to assign one. Only compare an avatar the user selected.
    const key = extrasKey(item.permissionMode, targets, rows(raw.skills ?? []).map(v => pathId(v.id)),
      raw.conversation_starters, p.explicitAvatar ? raw.avatar_url : null, raw.service_tier);
    if (await hash(key, a) !== p.extras) return null;
  } else if (item.permissionMode !== 'private') return null;
  if (await fingerprint(item, a) !== p.fingerprint &&
      (item.thinkingLevel !== '' || await fingerprint(item, a, true) !== p.fingerprint)) return null;
  return item;
}
async function withAttempt<T>(a: AgentCreationAttempt, fn: () => Promise<T>) {
  if (busy.has(a.key)) throw new AuthError('conflict');
  busy.add(a.key);
  try { return await fn(); } finally { busy.delete(a.key); }
}
export async function recoverAgentCreation(s: AgentSettingsScope, a: AgentCreationAttempt, current: () => boolean) {
  return withAttempt(a, async () => {
    const p = await pending(a);
    if (!p) return null;
    const item = await resolveCreation(s, a, p, current);
    ensureCurrent(current);
    if (!item) throw new AgentWriteUncertain();
    await store(a, null);
    return item;
  });
}
export async function dismissAgentCreation(s: AgentSettingsScope, a: AgentCreationAttempt, current: () => boolean) {
  return withAttempt(a, async () => {
    const p = await pending(a);
    if (!p) return;
    let found: AgentSettings | null;
    try {
      found = await resolveCreation(s, a, p, current);
    } catch (error) {
      // An agent can be deleted after a receipt is stored. Re-read the
      // workspace directory before allowing the user to close that record.
      if (!(error instanceof AuthError && error.kind === 'missing' && p.id)) throw error;
      await requireMembership(s);
      if (await byName(s, p.name)) throw new AgentWriteUncertain();
      found = null;
    }
    ensureCurrent(current);
    if (found) throw new AuthError('conflict');
    await store(a, null);
  });
}
export async function createConfiguredAgent(s: AgentSettingsScope, fields: Omit<AgentSettingsFields, 'thinkingLevel'> & {thinkingLevel?: string},
  a: AgentCreationAttempt, current: () => boolean, builder?: BuilderDraft, qoderId?:string) {
  return withAttempt(a, async () => {
    if (await pending(a)) throw new AgentWriteUncertain();
    const next = checked({ ...fields, thinkingLevel: fields.thinkingLevel ?? '' });
    const runtime = await checkRuntime(s, next.runtimeId);
    const binding = runtime.provider==='qoder_cloud' ? qoderId || builder?.qoder_agent_id : undefined;
    if (runtime.provider === 'qoder_cloud' && (!binding || next.model || next.thinkingLevel || builder?.service_tier || builder?.skill_ids.length ||
      !(await qoderCatalog(s)).some(item=>item.id===binding))) throw new AuthError('request');
    if (next.model || next.thinkingLevel || builder?.service_tier) {
      const invalidTier = await validateModelOptions(s, next, runtime.provider, current, true, builder?.service_tier);
      if (invalidTier || (builder?.service_tier && !next.model)) throw new AuthError('request');
    }
    if (await byName(s, next.name)) throw new AuthError('conflict');
    const record: Pending = { key: a.key, user: s.userId, workspace: s.workspace.id, name: next.name, fingerprint: await fingerprint(next, a) };
    if(binding) record.qoder=await hash(binding,a);
    const extras = builder && builderSettings(builder);
    if (extras) {
      record.explicitAvatar = !!extras.avatar_url;
      const targets = extras.invocation_targets.map(t => 'target_id' in t ? t.target_type + '/' + t.target_id : 'workspace');
      record.extras = await hash(extrasKey(extras.permission_mode, targets, [...extras.skill_ids], extras.conversation_starters, extras.avatar_url, extras.service_tier), a);
    }
    ensureCurrent(current); await store(a, record);
    if (!current()) { await store(a, null); throw new AuthError('sessionChange'); }
    try {
      const raw = object(await s.connection.request('/api/agents', 'POST', s.workspace.slug, {
        ...Object.fromEntries(fieldNames.map(key => [wire[key], next[key]])), permission_mode: 'private', ...extras,
        ...(binding && {runtime_config:{qoder_agent_id:binding}}),
      }));
      assertWorkspace(raw, s.workspace);
      record.id = pathId(raw.id);
      await store(a, record);
    } catch (error) {
      if (explicitRejection(error)) {
        await store(a, null);
        throw error;
      }
    }
    ensureCurrent(current);
    try {
      const item = await resolveCreation(s, a, record, current);
      ensureCurrent(current);
      if (!item) throw new AgentWriteUncertain();
      await store(a, null);
      return item;
    } catch (e) { if (accessFailure(e)) throw e; throw new AgentWriteUncertain(); }
  });
}
