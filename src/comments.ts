import { AuthError } from './auth.ts';
import { issuePath } from './issues.ts';
import { pathId, requiredString, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type CommentCursor = { before: string; id: string };

function cursorQuery(cursor?: CommentCursor) {
  return cursor ? `&before=${encodeURIComponent(cursor.before)}&before_id=${encodeURIComponent(cursor.id)}` : '';
}

function cursorTime(value: string) {
  return Date.parse(value.replace(/(\.\d{3})\d+/, '$1'));
}

function nextCursor(headers: Pick<Headers, 'get'> | undefined, cursor?: CommentCursor) {
  const before = headers?.get('X-Multica-Next-Before');
  const id = headers?.get('X-Multica-Next-Before-Id');
  if (!before && !id) return undefined;
  if (!before || !Number.isFinite(cursorTime(before)) || !id || !/^[a-zA-Z0-9_-]+$/.test(id) ||
      (before === cursor?.before && id === cursor.id)) throw new AuthError('protocol');
  return { before, id };
}

function readComments(response: unknown, workspace: Workspace, issueId: string) {
  const seen = new Set<string>();
  return rows(response).map((row) => {
    const id = requiredString(row.id);
    // Both reads use the authenticated workspace route. Upstream's shared
    // CommentResponse can omit workspace_id, but a supplied ID must agree.
    if (row.issue_id !== issueId || (row.workspace_id !== undefined && row.workspace_id !== workspace.id) ||
        seen.has(id) || typeof row.content !== 'string') throw new AuthError('protocol');
    seen.add(id);
    const files=row.deleted_at?[]:rows(row.attachments??[]).flatMap(a=>{
      if(a.workspace_id!==workspace.id || a.comment_id!==id || (a.issue_id!=null && a.issue_id!==issueId) || a.chat_session_id) return [];
      if(typeof a.size_bytes!=='number' || !Number.isSafeInteger(a.size_bytes) || a.size_bytes<0)throw new AuthError('protocol');
      return [{id:pathId(a.id),name:requiredString(a.filename),mime:requiredString(a.content_type),size:a.size_bytes}];
    });
    return {
      id, parentId: textField(row.parent_id), authorId: textField(row.author_id),
      authorType: textField(row.author_type), content: row.content,
      ...(row.source_task_id!=null && {sourceTaskId:pathId(row.source_task_id)}),
      ...(files.length>0 && {files}),
      createdAt: textField(row.created_at), deleted: !!row.deleted_at,
      ...(Number.isSafeInteger(row.revision) && Number(row.revision) > 0 && { revision: Number(row.revision) }),
      ...(!!row.resolved_at && { resolved: true }),
      ...((!!row.supplement_task_id || (Array.isArray(row.supplements) && row.supplements.length > 0)) && { supplement: true }),
      ...(Array.isArray(row.reactions) && { reactions: rows(row.reactions).map(value => {
        if (value.comment_id !== id) throw new AuthError('protocol');
        return { actor: pathId(value.actor_id), type: requiredString(value.actor_type), emoji: requiredString(value.emoji) };
      }) }),
    };
  });
}

export type DiscussionComment = ReturnType<typeof readComments>[number];
type CommentPage = { comments: DiscussionComment[]; next?: CommentCursor };
export type DiscussionPage = CommentPage & { lookupPath?: CommentCursor[]; lookupLimit?: boolean };

export async function readReplyParent(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, anchor: DiscussionComment, checkCompose: () => void,
  fullContent = false,
) {
  const second = Math.floor(cursorTime(anchor.createdAt) / 1000) * 1000;
  // Comment timestamps on the wire omit fractions. Start just above the
  // selected reply's second, then preserve the server's exact reply cursors.
  let cursor = anchor.parentId && Number.isFinite(second) ? {
    before: new Date(second + 1000).toISOString(), id: '00000000-0000-0000-0000-000000000000',
  } : undefined;
  const tail = !anchor.parentId ? '&tail=0' : cursor ? '&tail=20' : '';
  const path = `${issuePath(issueId)}/comments?thread=${encodeURIComponent(anchor.id)}${tail}`;
  const seenCursors = new Set<string>();
  for (;;) {
    checkCompose();
    let next: CommentCursor | undefined;
    let response: unknown;
    try {
      response = await connection.request(path + cursorQuery(cursor) + (fullContent ? '' : '&summary=true'), 'GET', workspace.slug,
        undefined, (headers) => { next = nextCursor(headers, cursor); });
    } catch (error) {
      if (!(error instanceof AuthError) || error.kind !== 'missing') throw error;
      const body = error.http?.body;
      const message = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
      if (message === 'thread anchor not found in this issue' || message === 'issue not found') throw error;
      // A gateway or older endpoint can also return 404 for this query.
      throw new AuthError('protocol');
    }
    checkCompose();
    const parent = readComments(response, workspace, issueId).find((comment) => comment.id === anchor.id);
    if (parent?.deleted) throw new AuthError('missing');
    if (parent) return parent;
    if (!next || !cursor || cursorTime(next.before) < second) throw new AuthError('protocol');
    const key = cursorQuery(next);
    if (seenCursors.has(key)) throw new AuthError('protocol');
    seenCursors.add(key);
    cursor = next;
  }
}

export async function listComments(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, cursor?: CommentCursor, thread?: string,
): Promise<CommentPage> {
  if (thread && !/^[a-zA-Z0-9_-]+$/.test(thread)) throw new AuthError('protocol');
  let next: CommentCursor | undefined;
  const query = thread ? `?thread=${thread}&tail=19` : '?recent=10';
  const response = await connection.request(
    issuePath(issueId) + '/comments' + query + cursorQuery(cursor), 'GET', workspace.slug,
    undefined, (headers) => { next = nextCursor(headers, cursor); },
  );
  const comments = readComments(response, workspace, issueId);
  const seen = new Set(comments.map((comment) => comment.id));
  // A thread page retains its root but can omit a reply's immediate parent.
  if (thread ? comments.filter((comment) => !comment.parentId).length !== 1 :
      comments.some((comment) => comment.parentId && !seen.has(comment.parentId))) throw new AuthError('protocol');
  return { comments, next };
}

const discussionLookupPages = 12;

export async function locateDiscussionComment(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, thread: string,
  path: CommentCursor[], checkScope: () => void,
): Promise<DiscussionPage> {
  const visited = new Set(path.map(cursorQuery));
  let lookupPath = path;
  for (let page = 0; page < discussionLookupPages; page++) {
    checkScope();
    const result = await listComments(connection, workspace, issueId, lookupPath.at(-1), thread);
    checkScope();
    const comment = result.comments.find((entry) => entry.id === thread);
    if (comment?.deleted) throw new AuthError('missing');
    if (comment) return { ...result, lookupPath };
    const next = result.next;
    if (!next) throw new AuthError('missing');
    const key = cursorQuery(next);
    if (visited.has(key)) throw new AuthError('protocol');
    if (page === discussionLookupPages - 1) return { ...result, lookupPath, lookupLimit: true };
    visited.add(key);
    lookupPath = [...lookupPath, next];
  }
  throw new AuthError('protocol');
}
