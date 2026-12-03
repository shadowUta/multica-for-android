import { AuthError, object } from './auth.ts';
import type { CollaborationScope } from './issueCollaboration.ts';
import { issuePath, readIssue } from './issues.ts';
import { pathId } from './workspaces.ts';
import { definitions, propertyTypes, type Directory, type Entry } from './workflowSettingsApi.ts';

export type Value = string | number | boolean | string[] | null;
type Definition = Pick<Entry, 'id' | 'type' | 'options' | 'archived' | 'name'>;
type Actor = Pick<Directory['actors'][number], 'id' | 'name'>;
export const sameValue = (left: Value, right: Value) => JSON.stringify(left) === JSON.stringify(right);
const reject = (): never => {
  throw new AuthError('request');
};
export const propertySignature = (def: Definition) =>
  JSON.stringify([def.type, def.archived, def.options.map((o) => [o.id, o.name])]);
function readValue(value: unknown): Value {
  if (value == null) return null;
  if (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value;
  throw new AuthError('protocol');
}
async function readBag(s: CollaborationScope) {
  const row = object(await s.connection.request(issuePath(s.issueId), 'GET', s.workspace.slug));
  const issue = readIssue(row, s.workspace);
  if (issue.id !== s.issueId || (issue.projectId ?? null) !== s.projectId) throw new AuthError('missing');
  return object(row.properties ?? {});
}
export async function readIssueProperties(s: CollaborationScope) {
  const [dir, bag] = await Promise.all([definitions(s, 'properties'), readBag(s)]);
  return {
    role: dir.role,
    actors: dir.actors,
    properties: dir.list
      .map((def) => ({ def, value: readValue(bag[def.id]) }))
      .filter((p) => !p.def.archived || p.value !== null),
  };
}
export type PropertySnapshot = Awaited<ReturnType<typeof readIssueProperties>>;
export type PropertyRow = PropertySnapshot['properties'][number];
function one(type: string, raw: unknown, def: Definition, actors: Actor[]) {
  if (typeof raw !== 'string') return reject();
  if (type === 'text') {
    if (!raw.trim() || raw.includes('\0') || [...raw].length > 2000) return reject();
    return raw;
  }
  const v = raw.trim();
  if (type === 'url') {
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      return reject();
    }
    if (
      !/^https?:\/\//i.test(v) ||
      !url.hostname ||
      /[\u0000-\u001f\u007f]/.test(v) ||
      encodeURIComponent(v).replace(/%[\dA-F]{2}/gi, '_').length > 2048
    )
      return reject();
    return v;
  }
  if (type === 'select' && def.options.some((o) => o.id === v)) return v;
  if (type === 'actor' && actors.some((a) => 'member:' + a.id === v)) return v;
  return reject();
}
export function normalizeProperty(def: Definition, raw: Value, actors: Actor[]): Value {
  if (raw === null) return null;
  if (def.archived || !Object.hasOwn(propertyTypes, def.type)) return reject();
  if (def.type === 'checkbox') return typeof raw === 'boolean' ? raw : reject();
  if (def.type === 'number') {
    if (
      typeof raw !== 'number' &&
      !(typeof raw === 'string' && /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(raw.trim()))
    )
      return reject();
    const n = Number(raw);
    return Number.isFinite(n) ? n : reject();
  }
  if (def.type === 'date') {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return reject();
    const day = new Date(raw + 'T00:00:00Z');
    return Number.isFinite(day.getTime()) && day.toISOString().startsWith(raw + 'T') ? raw : reject();
  }
  if (!def.type.startsWith('multi_')) return one(def.type, raw, def, actors);
  const inner = def.type.slice(6);
  if (!Array.isArray(raw) || !raw.length || (inner !== 'select' && raw.length > 20)) return reject();
  const canonical = [...new Set(raw.map((value) => one(inner, value, def, actors)))];
  if (inner !== 'select') return canonical;
  if (canonical.length > 50) return reject();
  return def.options.flatMap((opt) => (opt.id && canonical.includes(opt.id) ? [opt.id] : []));
}
export function displayProperty(def: Definition, value: Value, actors: Actor[]): string {
  if (value === null) return '未设置';
  if (typeof value === 'boolean') return value ? '是' : '否';
  const label = (v: string) => {
    if (def.type.endsWith('select')) return def.options.find((o) => o.id === v)?.name ?? '已移除的选项';
    if (def.type.endsWith('actor')) return actors.find((a) => 'member:' + a.id === v)?.name ?? '已离开的成员';
    return v;
  };
  return Array.isArray(value) ? value.map(label).join('\n') : label(String(value));
}
export async function saveProperty(s: CollaborationScope, before: PropertyRow, raw: Value, live: () => boolean) {
  const snapshot = await readIssueProperties(s);
  const current = snapshot.properties.find((p) => p.def.id === before.def.id);
  if (!current) throw new AuthError('missing');
  if (snapshot.role === 'guest') throw new AuthError('forbidden');
  if (propertySignature(current.def) !== propertySignature(before.def)) throw new AuthError('conflict');
  const wanted = normalizeProperty(current.def, raw, snapshot.actors);
  if (!live()) throw new AuthError('sessionChange');
  if (sameValue(current.value, wanted)) return;
  if (!sameValue(current.value, before.value)) throw new AuthError('conflict');
  const route = issuePath(s.issueId) + '/properties/' + pathId(current.def.id);
  try {
    const response = object(
      await s.connection.request(
        route,
        wanted === null ? 'DELETE' : 'PUT',
        s.workspace.slug,
        wanted === null ? undefined : { value: wanted }
      )
    );
    if (
      !Number.isSafeInteger(response.issue_revision) ||
      !sameValue(readValue(object(response.properties)[current.def.id]), wanted)
    )
      throw new AuthError('protocol');
  } catch (error) {
    if (!(error instanceof AuthError) || !['network', 'timeout', 'server'].includes(error.kind)) throw error;
    if (!live()) throw new AuthError('sessionChange');
    if (!sameValue(readValue((await readBag(s))[current.def.id]), wanted)) throw error;
    return;
  }
  if (!live()) throw new AuthError('sessionChange');
  if (!sameValue(readValue((await readBag(s))[current.def.id]), wanted)) throw new AuthError('conflict');
}
