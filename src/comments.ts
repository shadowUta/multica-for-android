import { AuthError } from './auth.ts';
import { issuePath } from './issues.ts';
import { requiredString, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type CommentCursor = { before: string; id: string };

export async function listComments(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, cursor?: CommentCursor,
) {
  const query = cursor ? `&before=${encodeURIComponent(cursor.before)}&before_id=${encodeURIComponent(cursor.id)}` : '';
  let next: CommentCursor | undefined;
  const response = await connection.request(
    issuePath(issueId) + '/comments?recent=10' + query, 'GET', workspace.slug, undefined, (headers) => {
      const before = headers?.get('X-Multica-Next-Before');
      const id = headers?.get('X-Multica-Next-Before-Id');
      if (!before && !id) return;
      if (!before || !Number.isFinite(Date.parse(before)) || !id || !/^[a-zA-Z0-9_-]+$/.test(id) ||
          (before === cursor?.before && id === cursor.id)) throw new AuthError('protocol');
      next = { before, id };
    },
  );
  const seen = new Set<string>();
  const comments = rows(response).map((row) => {
    const id = requiredString(row.id);
    if (row.issue_id !== issueId || (row.workspace_id !== undefined && row.workspace_id !== workspace.id) ||
        seen.has(id) || typeof row.content !== 'string') throw new AuthError('protocol');
    seen.add(id);
    return {
      id, parentId: textField(row.parent_id), authorId: textField(row.author_id),
      authorType: textField(row.author_type), content: row.content,
      createdAt: textField(row.created_at), deleted: !!row.deleted_at,
    };
  });
  if (comments.some((comment) => comment.parentId && !seen.has(comment.parentId))) throw new AuthError('protocol');
  return { comments, next };
}
