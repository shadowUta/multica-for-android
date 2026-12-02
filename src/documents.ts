import { AuthError, httpsOrigin, object } from './auth.ts';
import { assertWorkspace, requiredString, rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type DocScope = { workspace: Workspace; connection: WorkspaceConnection };
type DocumentMetadata = { creator?: { type: 'member' | 'agent'; id: string }; updatedAt?: string };
export type DocumentRow = DocumentMetadata & { id: string; title: string; folder: string | null; revision: number };
export type DocumentBody = DocumentRow & { content: string };
export type DocumentFolder = DocumentMetadata & { id: string; parent: string | null; title: string };
export type DocumentTree = { folders: DocumentFolder[]; docs: DocumentRow[] };

function metadata(row: Record<string, unknown>): DocumentMetadata {
  const result: DocumentMetadata = {};
  if (row.created_by_type === 'member' || row.created_by_type === 'agent') {
    if (typeof row.created_by_id === 'string' && row.created_by_id) {
      result.creator = { type: row.created_by_type, id: id(row.created_by_id) };
    }
  }
  if (typeof row.updated_at === 'string' && row.updated_at) result.updatedAt = row.updated_at;
  return result;
}

function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(value)) throw new AuthError('protocol');
  return value;
}
function title(value: unknown) {
  if (typeof value !== 'string') throw new AuthError('protocol');
  return value;
}
function readSummary(scope: DocScope, row: Record<string, unknown>): DocumentRow {
  assertWorkspace(row, scope.workspace);
  if (typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision <= 0) throw new AuthError('protocol');
  return { id: id(row.id), title: title(row.title), folder: row.folder_id === null ? null : id(row.folder_id),
    revision: row.revision, ...metadata(row) };
}
function readBody(scope: DocScope, value: unknown, expected?: string): DocumentBody {
  const row = object(value);
  const summary = readSummary(scope, row);
  if ((expected && summary.id !== expected) || typeof row.content !== 'string') throw new AuthError('protocol');
  return { ...summary, content: row.content };
}
export async function loadDocumentTree(scope: DocScope) {
  const response = object(await scope.connection.request('/api/docs', 'GET', scope.workspace.slug));
  const folders: DocumentFolder[] = rows(response.folders).map((row) => {
    assertWorkspace(row, scope.workspace);
    return { id: id(row.id), title: requiredString(row.title), parent: row.parent_id === null ? null : id(row.parent_id), ...metadata(row) };
  });
  const docs = rows(response.docs).map((row) => readSummary(scope, row));
  const parents = new Map(folders.map((f) => [f.id, f.parent]));
  if (parents.size !== folders.length || new Set(docs.map((d) => d.id)).size !== docs.length ||
      docs.some((d) => d.folder !== null && !parents.has(d.folder))) throw new AuthError('protocol');
  const resolved = new Set<string>();
  for (const folder of folders) {
    const visited = new Set<string>();
    let ancestor: string | null = folder.id;
    while (ancestor !== null && !resolved.has(ancestor)) {
      if (visited.has(ancestor) || !parents.has(ancestor)) throw new AuthError('protocol');
      visited.add(ancestor);
      ancestor = parents.get(ancestor)!;
    }
    for (const ancestor of visited) resolved.add(ancestor);
  }
  return { folders, docs };
}
export function readDocument(scope: DocScope, ref: string) {
  return scope.connection.request('/api/docs/' + id(ref) + '?flush=true', 'GET', scope.workspace.slug)
    .then((value) => readBody(scope, value, ref));
}
export async function saveDocument(scope: DocScope, base: DocumentBody, draft: { title: string; content: string }) {
  const nextTitle = draft.title.trim();
  if ([...nextTitle].length > 300 || /\0/.test(nextTitle + draft.content)) throw new AuthError('request');
  if (nextTitle === base.title && draft.content === base.content) return base;
  const response = await scope.connection.request('/api/docs/' + id(base.id), 'PATCH', scope.workspace.slug, {
    base_revision: base.revision, ...(nextTitle !== base.title && { title: nextTitle }),
    ...(draft.content !== base.content && { content: draft.content }),
  });
  const saved = readBody(scope, response, base.id);
  if (saved.revision < base.revision) throw new AuthError('protocol');
  return saved;
}
export async function createDocumentItem(scope: DocScope, kind: 'folder' | 'doc', name: string, parent: string | null) {
  const value = name.trim();
  if (!value || value.includes('\0') || [...value].length > (kind === 'folder' ? 200 : 300)) throw new AuthError('request');
  const folder = parent === null ? null : id(parent);
  const row = object(await scope.connection.request(kind === 'doc' ? '/api/docs' : '/api/doc-folders', 'POST', scope.workspace.slug,
    kind === 'doc' ? { title: value, folder_id: folder } : { title: value, parent_id: folder }));
  assertWorkspace(row, scope.workspace);
  if (row.title !== value || (kind === 'doc' ? row.folder_id : row.parent_id) !== folder) throw new AuthError('protocol');
  return id(row.id);
}
export async function replaceDocumentText(scope: DocScope, ref: string, original: string, replacement: string, all = false) {
  if (!original || original === replacement || /\0/.test(original + replacement)) throw new AuthError('request');
  const response = await scope.connection.request('/api/docs/' + id(ref) + '/edits', 'POST', scope.workspace.slug,
    { edits: [{ old_text: original, new_text: replacement, ...(all && { replace_all: true }) }] });
  return readBody(scope, response, ref);
}
export async function docTicket(scope: DocScope, docId: string) {
  const row = object(await scope.connection.request('/api/docs/' + id(docId) + '/collab-ticket', 'POST', scope.workspace.slug));
  if (row.enabled === false) return null;
  if (row.enabled !== true || row.document !== 'doc:' + docId || typeof row.token !== 'string' || !row.token ||
      typeof row.expires_at !== 'string' || !Number.isFinite(Date.parse(row.expires_at)) || Date.parse(row.expires_at) <= Date.now()) {
    throw new AuthError('protocol');
  }
  return { document: row.document, token: row.token };
}
export function collabAddress(origin: string) { return httpsOrigin(origin).replace(/^https:/, 'wss:') + '/collab'; }
