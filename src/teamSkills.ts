import { AuthError, object, type PickedAttachment, type SkillConflictStrategy } from './auth.ts';
import { adminRequest, memberRole, members, type AdminScope } from './administrationApi.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export type ArchiveConflict = { id: string; name: string; overwrite: boolean };
export type SkillArchive = { name: string; revision: number; files: Record<string,string> };
const archiveLimit = 16 * 1024 * 1024;
export const validArchive = (file: PickedAttachment) =>
  /\.(skill|zip)$/i.test(file.name) && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= archiveLimit;

function check(live: () => boolean) {
  if (!live()) throw new AuthError('sessionChange');
}
function conflictIdentity(raw: unknown, userId: string): ArchiveConflict {
  const item = object(raw);
  return { id: pathId(item.id), name: requiredString(item.name), overwrite: item.can_overwrite === true && item.created_by === userId };
}
export async function importArchive(s: AdminScope, file: PickedAttachment, strategy: SkillConflictStrategy,
  conflict: ArchiveConflict | undefined, signal: AbortSignal, current: () => boolean) {
  const role = memberRole(await members(s), s.userId);
  if (role === 'guest') throw new AuthError('forbidden');
  if (!s.connection.importSkillArchive || !validArchive(file)) throw new AuthError('request');
  if (strategy !== 'fail') {
    if (!conflict) throw new AuthError('conflict');
    const existing = object(await adminRequest(s, '/api/skills/' + pathId(conflict.id) + '?include=metadata'));
    assertWorkspace(existing,s.workspace);
    if (existing.id !== conflict.id || existing.name !== conflict.name) throw new AuthError('conflict');
    if (strategy === 'overwrite' && (!conflict.overwrite || existing.created_by !== s.userId)) throw new AuthError('forbidden');
  }
  check(() => current() && !signal.aborted);
  let value: unknown;
  try {
    value = await s.connection.importSkillArchive(s.workspace,file,strategy,signal);
  } catch (error) {
    if (error instanceof AuthError && error.http?.status === 409 && strategy === 'fail') {
      const existing = object(error.http.body).existing_skill;
      if (existing) return { kind:'conflict' as const, existing:conflictIdentity(existing,s.userId) };
    }
    throw error;
  }
  check(() => current() && !signal.aborted);
  const result = object(value);
  if (result.status === 'skipped' && strategy === 'skip') {
    const existing = conflictIdentity(result.existing_skill,s.userId);
    if (existing.id !== conflict?.id) throw new AuthError('conflict');
    return {kind:'saved' as const, id:existing.id};
  }
  if (result.status !== 'created' && result.status !== 'updated') throw new AuthError('protocol');
  const saved = object(result.skill);
  assertWorkspace(saved,s.workspace);
  if (result.status === 'updated' && (strategy !== 'overwrite' || saved.id !== conflict?.id)) throw new AuthError('protocol');
  return {kind:'saved' as const, id:pathId(saved.id)};
}
function revision(row: Record<string,unknown>) {
  if (typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1) throw new AuthError('protocol');
  return row.revision;
}
export async function verifyArchive(s: AdminScope, id: string, expected: number) {
  const row = object(await adminRequest(s, '/api/skills/' + pathId(id) + '?include=metadata'));
  assertWorkspace(row,s.workspace);
  if (row.id !== id || revision(row) !== expected) throw new AuthError('conflict');
}
function utf8Size(text: string) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}
export async function readArchive(s: AdminScope, id: string): Promise<SkillArchive> {
  const row = object(await adminRequest(s, '/api/skills/' + pathId(id) + '?include=content'));
  assertWorkspace(row,s.workspace);
  if (row.id !== id || typeof row.content !== 'string') throw new AuthError('protocol');
  const files: Record<string,string> = Object.create(null);
  const assets = rows(row.files);
  if (assets.length > 512 || utf8Size(row.content) > 1024 * 1024) throw new AuthError('request');
  files['SKILL.md'] = row.content;
  let bytes = 0;
  for (const file of assets) {
    const path = requiredString(file.path);
    const parts = path.split('/');
    if (file.skill_id !== id || typeof file.content !== 'string' || /[\\:\u0000-\u001f\u007f]/u.test(path) ||
      parts.some(p => !p || p === '.' || p === '..') || parts.at(-1)?.toLowerCase() === 'skill.md' || Object.hasOwn(files,path)) throw new AuthError('protocol');
    const length = utf8Size(file.content);
    bytes += length;
    if (length > 1024 * 1024 || bytes > 8 * 1024 * 1024) throw new AuthError('request');
    files[path] = file.content;
  }
  return { name:requiredString(row.name), revision:revision(row), files };
}

export type Binding = 'unassigned'|'enabled'|'disabled';
export async function skillAgentDirectory(s: AdminScope, id: string) {
  return rows(await adminRequest(s, '/api/agents')).filter(a=>!a.archived_at).map(a=>{
    assertWorkspace(a,s.workspace);
    const skills = a.skills == null ? [] : rows(a.skills);
    const assigned = skills.find(skill => skill.id === id);
    if (assigned && typeof assigned.enabled !== 'boolean') throw new AuthError('protocol');
    return { id:pathId(a.id), name:requiredString(a.name), owner:textField(a.owner_id), restricted:a.runtime_provider === 'qoder_cloud',
      binding:(assigned ? assigned.enabled ? 'enabled' : 'disabled' : 'unassigned') as Binding };
  });
}
function assignment(s: AdminScope, value: unknown, skillId: string): Binding {
  const bound = rows(value).map(row => {
    assertWorkspace(row,s.workspace);
    if (typeof row.enabled !== 'boolean') throw new AuthError('protocol');
    return {id:pathId(row.id), enabled:row.enabled};
  }).find(row => row.id === skillId);
  return bound ? bound.enabled ? 'enabled' : 'disabled' : 'unassigned';
}
export async function setSkillBinding(s: AdminScope, id: string, agentId: string, before: Binding, next: Binding, live: () => boolean) {
  const role = memberRole(await members(s),s.userId);
  const base = '/api/agents/' + pathId(agentId);
  const agent = object(await adminRequest(s,base));
  assertWorkspace(agent,s.workspace);
  if (agent.id !== agentId || agent.archived_at || role === 'guest' ||
    (role === 'member' && agent.owner_id !== s.userId)) throw new AuthError('forbidden');
  const url = base + '/skills';
  if (assignment(s,await adminRequest(s,url),id) !== before || next === before) throw new AuthError('conflict');
  check(live);
  const path = url + '/' + pathId(id);
  let result: unknown;
  if (next === 'unassigned') result = await adminRequest(s,path,'DELETE');
  else if (before === 'unassigned' && next === 'enabled') result = await adminRequest(s,url+'/add','POST',{skill_ids:[id]});
  else if (before !== 'unassigned') result = await adminRequest(s,path+'/enabled','PUT',{enabled:next==='enabled'});
  else throw new AuthError('request');
  if (assignment(s,result,id) !== next) throw new AuthError('protocol');
}
