import { AuthError, object } from './auth.ts';
import { canCreateProject, checkedProjectFields, checkProjectScope, explicitProjectRejection, fieldKeys, projectPayload,
  ProjectWriteUncertain, readProjectSettings, requirePrivateProjects, verifyProjectLead, withProjectLock,
  type ProjectFields, type ProjectScope, type ProjectSettings } from './projectSettings.ts';
import type { SessionStorage } from './session.ts';
import { assertWorkspace, pathId, requiredString, rows } from './workspaces.ts';

export type ProjectCreationAttempt = { key: string; storage: SessionStorage; digest?: (text: string) => Promise<string> };
type Pending = { key: string; user: string; workspace: string; title: string; fingerprint: string; before: string[]; id?: string };

async function pending(a: ProjectCreationAttempt): Promise<Pending | null> {
  try {
    const stored = await a.storage.read();
    if (stored === null) return null;
    const value: unknown = JSON.parse(stored);
    if (value === null) return null;
    const row = object(value);
    if (row.key !== a.key || typeof row.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(row.fingerprint) ||
        !Array.isArray(row.before)) throw new Error();
    return { key: a.key, user: pathId(row.user), workspace: pathId(row.workspace), title: requiredString(row.title),
      fingerprint: row.fingerprint, before: row.before.map(pathId), ...(row.id != null && { id: pathId(row.id) }) };
  } catch { throw new AuthError('storage'); }
}
async function store(a: ProjectCreationAttempt, record: Pending | null) {
  try { await a.storage.write(JSON.stringify(record)); } catch { throw new AuthError('storage'); }
}
export async function readProjectCreation(a: ProjectCreationAttempt) { return !!(await pending(a)); }
async function fingerprint(a: ProjectCreationAttempt, fields: ProjectFields) {
  const value = JSON.stringify(fieldKeys.map(key => fields[key]));
  if (a.digest) return a.digest(value);
  const { digestStringAsync, CryptoDigestAlgorithm } = await import('expo-crypto');
  return digestStringAsync(CryptoDigestAlgorithm.SHA256, value);
}
async function requireCreator(s: ProjectScope) {
  if (!await canCreateProject(s)) throw new AuthError('forbidden');
}
function checkRecord(s: ProjectScope, record: Pending) {
  if (record.user !== s.userId || record.workspace !== s.workspace.id) throw new AuthError('storage');
}
// Without a limit the upstream returns all visible matches, including archived
// ones when requested. Retain only pre-existing IDs of the exact same title.
async function byTitle(s: ProjectScope, title: string) {
  const url = '/api/projects?include_archived=true&q=' + encodeURIComponent(title);
  const result = object(await s.connection.request(url, 'GET', s.workspace.slug));
  const projects = rows(result.projects);
  if (result.has_more !== false || result.total !== projects.length) throw new AuthError('protocol');
  const ids = projects.flatMap(row => {
    assertWorkspace(row, s.workspace);
    const id = pathId(row.id);
    return requiredString(row.title) === title ? [id] : [];
  });
  if (new Set(ids).size !== ids.length) throw new AuthError('protocol');
  return ids;
}
async function match(s: ProjectScope, a: ProjectCreationAttempt, record: Pending, id: string, current: () => boolean) {
  if (record.before.includes(id) || record.id && record.id !== id) return null;
  const item = await readProjectSettings(s, id);
  checkProjectScope(current);
  if (item.creatorType !== 'member' || item.creatorId !== s.userId) return null;
  // A validated POST supplied the ID. The project may since have been edited.
  if (record.id === id) return item;
  return await fingerprint(a, item) === record.fingerprint ? item : null;
}
async function ownedRecord(s: ProjectScope, a: ProjectCreationAttempt, current: () => boolean) {
  checkProjectScope(current);
  const record = await pending(a);
  if (record) {
    checkRecord(s, record);
    await requireCreator(s);
    checkProjectScope(current);
  }
  return record;
}
export async function listProjectCreationCandidates(s: ProjectScope, a: ProjectCreationAttempt, current: () => boolean) {
  return withProjectLock(a.key, async () => {
    const record = await ownedRecord(s, a, current);
    if (!record) return [];
    const ids = record.id ? [record.id] : await byTitle(s, record.title);
    const candidates: ProjectSettings[] = [];
    for (const id of ids) {
      checkProjectScope(current);
      const item = await match(s, a, record, id, current);
      if (item) candidates.push(item);
    }
    return candidates;
  });
}
export async function confirmProjectCreation(s: ProjectScope, a: ProjectCreationAttempt, id: string, current: () => boolean) {
  return withProjectLock(a.key, async () => {
    const record = await ownedRecord(s, a, current);
    if (!record) throw new AuthError('missing');
    const item = await match(s, a, record, pathId(id), current);
    if (!item) throw new ProjectWriteUncertain();
    checkProjectScope(current);
    await store(a, null);
    return item;
  });
}
export async function recoverProjectCreation(s: ProjectScope, a: ProjectCreationAttempt, current: () => boolean) {
  return withProjectLock(a.key, async () => {
    const record = await ownedRecord(s, a, current);
    if (!record) return null;
    // The API permits duplicate titles. Even a single new exact match may be
    // a simultaneous creation on another device. Let the user select its ID.
    if (!record.id) throw new ProjectWriteUncertain();
    const item = await match(s, a, record, record.id, current);
    checkProjectScope(current);
    if (!item) throw new ProjectWriteUncertain();
    await store(a, null);
    return item;
  });
}
export async function dismissProjectCreation(s: ProjectScope, a: ProjectCreationAttempt, current: () => boolean) {
  return withProjectLock(a.key, async () => {
    const record = await ownedRecord(s, a, current);
    if (!record) return;
    // This is a deliberate dismissal of a local record after the user has
    // checked the directory. It never resubmits or removes a server project.
    await byTitle(s, record.title);
    checkProjectScope(current);
    await store(a, null);
  });
}
export async function createManagedProject(s: ProjectScope, fields: ProjectFields, a: ProjectCreationAttempt, current: () => boolean) {
  return withProjectLock(a.key, async () => {
    if (await pending(a)) throw new ProjectWriteUncertain();
    checkProjectScope(current);
    const next = checkedProjectFields(fields);
    if (next.leadId) await verifyProjectLead(s, next);
    else await requireCreator(s);
    if (next.visibility === 'private') await requirePrivateProjects(s);
    const before = await byTitle(s, next.title);
    const record: Pending = { key: a.key, user: s.userId, workspace: s.workspace.id, title: next.title,
      before, fingerprint: await fingerprint(a, next) };
    checkProjectScope(current);
    await store(a, record);
    if (!current()) { await store(a, null); throw new AuthError('sessionChange'); }
    try {
      const row = object(await s.connection.request('/api/projects', 'POST', s.workspace.slug, projectPayload(next, fieldKeys)));
      assertWorkspace(row, s.workspace);
      const id = pathId(row.id);
      if (before.includes(id) || row.creator_type !== 'member' || row.creator_id !== s.userId ||
          row.title !== next.title || row.visibility !== next.visibility) throw new ProjectWriteUncertain();
      record.id = id;
      await store(a, record);
    } catch (e) {
      if (explicitProjectRejection(e)) { await store(a, null); throw e; }
      throw new ProjectWriteUncertain();
    }
    checkProjectScope(current);
    try {
      const item = await match(s, a, record, record.id, current);
      checkProjectScope(current);
      if (!item) throw new ProjectWriteUncertain();
      await store(a, null);
      return item;
    } catch (e) {
      if (e instanceof AuthError && ['forbidden','missing','signedOut','sessionChange'].includes(e.kind)) throw e;
      throw new ProjectWriteUncertain();
    }
  });
}
