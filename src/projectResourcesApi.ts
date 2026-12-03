import { adminRequest, type AdminScope } from './administrationApi.ts';
import { AuthError, object } from './auth.ts';
import { count, projectRights, projectRoute } from './projectOperationsApi.ts';
import { checkProjectScope } from './projectSettings.ts';
import { assertWorkspace, pathId, readRuntime, requiredString, rows, textField } from './workspaces.ts';

export type ResourceKind = 'github_repo' | 'local_directory';
const resourcePath = (id: string) => projectRoute(id) + '/resources';
function parseResource(s: AdminScope, projectId: string, raw: unknown) {
  const r = object(raw);
  assertWorkspace(r,s.workspace);
  if (r.project_id !== projectId || !Number.isSafeInteger(r.position)) throw new AuthError('protocol');
  const ref = object(r.resource_ref);
  return {id: pathId(r.id), projectId, kind: requiredString(r.resource_type), label: textField(r.label),
    position: Number(r.position), ref};
}
export type ProjectResource = ReturnType<typeof parseResource>;
export type ResourceFields = {kind: ResourceKind; label: string; address: string; branch: string; ref: string;
  directory: string; daemon: string; mode: string; position?: number};
export function resourceAddress(url: string) {
  try {
    const value = new URL(url);
    if (value.host) return value.host + value.pathname;
  } catch { /* A repository may use an scp-style name. */ }
  return url.replace(/^[^/:@\s]+@/, '').split(/[?#]/, 1)[0];
}
export function resourceFields(item?: ProjectResource): ResourceFields {
  const ref = item?.ref ?? {};
  return {kind: item?.kind === 'local_directory' ? 'local_directory' : 'github_repo',
    label: item?.label || textField(ref.label), address: '', branch: textField(ref.default_branch_hint),
    ref: textField(ref.ref), directory: textField(ref.local_path), daemon: textField(ref.daemon_id),
    mode: textField(ref.execution_mode) || 'in_place', position: item?.position};
}
export async function projectResources(s: AdminScope, id: string) {
  const data = object(await adminRequest(s, resourcePath(id)));
  const items = rows(data.resources).map(r => parseResource(s,id,r));
  if (count(data.total) !== items.length) throw new AuthError('protocol');
  return items;
}
export async function resourceMachines(s: AdminScope) {
  const [raw, config] = await Promise.all([adminRequest(s,'/api/runtimes'), adminRequest(s,'/api/config').catch(() => ({}))]);
  const machines = new Map<string,{id: string; name: string; seen: number; worktree: boolean; selectable: boolean}>();
  for (const row of rows(raw)) {
    const runtime = readRuntime(row,s.workspace,s.userId);
    const id = textField(row.daemon_id);
    if (!id) continue;
    const seen = Date.parse(runtime.lastSeen) || 0;
    const previous = machines.get(id);
    const selectable = !!previous?.selectable || runtime.selectable;
    if (previous && previous.seen >= seen) { previous.selectable = selectable; continue; }
    const caps = object(row.metadata ?? {}).capabilities;
    machines.set(id,{id, name: runtime.device || runtime.name, seen, selectable, worktree: object(config).local_worktree_supported === true &&
      Array.isArray(caps) && caps.includes('local-worktree-v1')});
  }
  return [...machines.values()].filter(m => m.selectable);
}
function changes(base: ProjectResource | undefined, next: ResourceFields) {
  if (base && base.kind !== next.kind) throw new AuthError('request');
  const before = resourceFields(base);
  const ref = {...base?.ref};
  let changed = false;
  function set(key: string, value: string, old: string) {
    const v = value.trim();
    if (!base || old !== v) { changed = true; if (v) ref[key] = v; else delete ref[key]; }
  }
  if (next.kind === 'github_repo') {
    if (next.address.trim() || !base) {
      if (!next.address.trim()) throw new AuthError('request');
      set('url',next.address,textField(base?.ref.url));
    }
    set('default_branch_hint',next.branch,before.branch);
    set('ref',next.ref,before.ref);
  } else {
    if (!next.daemon.trim() || !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(next.directory.trim()) ||
        !['in_place','worktree'].includes(next.mode)) throw new AuthError('request');
    set('local_path',next.directory,before.directory);
    set('daemon_id',next.daemon,before.daemon);
    set('execution_mode',next.mode,before.mode);
  }
  const body: {resource_type?: string; resource_ref?: Record<string,unknown>; label?: string; position?: number} = {};
  if (!base) body.resource_type = next.kind;
  if (changed) body.resource_ref = ref;
  if (!base || next.label.trim() !== before.label) body.label = next.label.trim();
  if (next.position !== undefined && next.position !== before.position) {
    if (!Number.isInteger(next.position) || next.position < 0 || next.position > 2147483647) throw new AuthError('request');
    body.position = next.position;
  }
  return body;
}
export async function changeProjectResource(s: AdminScope, id: string, base: ProjectResource | undefined,
  next: ResourceFields | undefined, live: () => boolean) {
  const {canEditResources} = await projectRights(s,id);
  if (!canEditResources) throw new AuthError('forbidden');
  const items = await projectResources(s,id);
  if (base && (base.projectId !== id || JSON.stringify(base) !== JSON.stringify(items.find(item => item.id === base.id)))) throw new AuthError('conflict');
  const path = resourcePath(id) + (base ? '/' + pathId(base.id) : '');
  if (!next) {
    if (!base) throw new AuthError('request');
    checkProjectScope(live);
    await adminRequest(s,path,'DELETE');
    return;
  }
  const body = changes(base,next);
  if (!Object.keys(body).length) return;
  if (next.kind === 'local_directory' && body.resource_ref) {
    const machine = (await resourceMachines(s)).find(m => m.id === next.daemon);
    if (!machine) throw new AuthError('forbidden');
    if (next.mode === 'worktree' && !machine.worktree) throw new AuthError('request');
    if (items.some(r => r.id !== base?.id && r.kind === next.kind && r.ref.daemon_id === next.daemon)) throw new AuthError('conflict');
  }
  checkProjectScope(live);
  const received = parseResource(s,id,await adminRequest(s,path,base ? 'PUT' : 'POST',body));
  if (base && received.id !== base.id || received.kind !== next.kind ||
      next.kind === 'local_directory' && body.resource_ref && next.mode === 'worktree' && received.ref.execution_mode !== 'worktree') {
    throw new AuthError('protocol');
  }
}
