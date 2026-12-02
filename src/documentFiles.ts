import { AuthError, object } from './auth.ts';
import { loadDocumentTree, type DocScope, type DocumentFolder, type DocumentTree } from './documents.ts';
import { assertWorkspace, pathId } from './workspaces.ts';
import { readPreviewMember } from './workflowPreviews.ts';

export type DirectoryEntry = DocumentFolder & { kind: 'folder' | 'doc'; revision?: number };
export type FileOperation = { kind: 'rename'; title: string } | { kind: 'move'; parent: string | null } | { kind: 'delete' };

export function directoryEntries(tree: DocumentTree): DirectoryEntry[] {
  return [
    ...tree.folders.map(row => ({ ...row, kind: 'folder' as const })),
    ...tree.docs.map(row => ({ ...row, parent: row.folder, kind: 'doc' as const })),
  ];
}

export function folderPath(tree: DocumentTree, folder: string | null) {
  const parents = new Map(tree.folders.map(item => [item.id, item]));
  const path: DocumentFolder[] = [];
  for (let current = folder && parents.get(folder); current; current = current.parent && parents.get(current.parent)) {
    path.push(current);
  }
  return path.reverse();
}

export function canManageDocuments(role?: string) {
  return role === 'member' || role === 'owner' || role === 'admin';
}

export async function canDeleteDocumentEntry(scope: DocScope, userId: string, role: string, entry: DirectoryEntry) {
  if (role === 'owner' || role === 'admin') return true;
  if (role !== 'member' || !entry.creator) return false;
  if (entry.creator.type === 'member') return entry.creator.id === userId;
  const id = pathId(entry.creator.id);
  const agent = object(await scope.connection.request('/api/agents/' + id, 'GET', scope.workspace.slug));
  assertWorkspace(agent, scope.workspace);
  return agent.id === id && agent.owner_id === userId;
}

function findEntry(tree: DocumentTree, entry: DirectoryEntry) {
  return directoryEntries(tree).find(item => item.id === entry.id && item.kind === entry.kind);
}

export async function changeDocumentEntry(
  scope: DocScope, userId: string, base: DirectoryEntry, operation: FileOperation, current: () => boolean,
) {
  const [tree, member] = await Promise.all([loadDocumentTree(scope), readPreviewMember(scope.connection, scope.workspace, userId)]);
  const item = findEntry(tree, base);
  if (!canManageDocuments(member.role)) throw new AuthError('forbidden');
  if (!item) throw new AuthError('missing');
  if (item.title !== base.title || item.parent !== base.parent || item.revision !== base.revision ||
      item.updatedAt !== base.updatedAt) throw new AuthError('conflict');
  const folder = item.kind === 'folder';
  const path = (folder ? '/api/doc-folders/' : '/api/docs/') + pathId(item.id);
  if (operation.kind === 'delete') {
    if (!await canDeleteDocumentEntry(scope, userId, member.role, item)) throw new AuthError('forbidden');
    if (folder && directoryEntries(tree).some(child => child.parent === item.id)) throw new AuthError('conflict');
  } else if (operation.kind === 'rename') {
    const value = operation.title.trim();
    if (!value || value.includes('\0') || [...value].length > (folder ? 200 : 300)) throw new AuthError('request');
  } else if (operation.parent !== null) {
    const destination = folderPath(tree, operation.parent);
    if (!destination.length || (folder && destination.some(parent => parent.id === item.id))) throw new AuthError('conflict');
  }
  if (!current()) throw new AuthError('request');
  try {
    if (operation.kind === 'delete') {
      await scope.connection.request(path, 'DELETE', scope.workspace.slug);
    } else if (operation.kind === 'rename') {
      await scope.connection.request(path, 'PATCH', scope.workspace.slug, folder
        ? { title: operation.title.trim() } : { title: operation.title.trim(), base_revision: item.revision });
    } else {
      await scope.connection.request(path + '/move', 'POST', scope.workspace.slug, folder
        ? { parent_id: operation.parent } : { folder_id: operation.parent });
    }
  } catch (error) {
    if (!(error instanceof AuthError) || !['network', 'server', 'protocol'].includes(error.kind)) throw error;
    // An interrupted response may follow a committed write. Reconcile using the original item ID.
  }
  if (!current()) return;
  const after = findEntry(await loadDocumentTree(scope), item);
  const matched = operation.kind === 'delete' ? !after : operation.kind === 'rename'
    ? after?.title === operation.title.trim() : after?.parent === operation.parent;
  if (!matched) throw new AuthError('network');
}
