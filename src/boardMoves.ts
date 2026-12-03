import { AuthError, object } from './auth.ts';
import { readBoardRows, readProjectBoard } from './board.ts';
import { getIssue, issuePath, readIssue, type Issue } from './issues.ts';
import type { IssueWriteScope } from './issueMutations.ts';
import { previewStatus, readPreviewMember } from './workflowPreviews.ts';

type Scope = IssueWriteScope & { projectId: string };
export type BoardMove = Awaited<ReturnType<typeof planBoardMove>>;
function active(current: () => boolean) {
  if (!current()) throw new AuthError('sessionChange');
}
async function pageOrder(
  s: Scope,
  status: string,
  source: string,
  dropBefore: string | null,
  current: () => boolean
) {
  let cursor: string | null = null,
    previous: string | null = null;
  const seen = new Set<string>();
  do {
    const page = await readBoardRows(
      s.connection,
      s.workspace,
      s.projectId,
      { status, key: 'status:' + status },
      cursor
    );
    active(current);
    for (const row of page.issues) {
      if (row.id === source) continue;
      if (row.id === dropBefore) return { before_id: previous, after_id: row.id };
      previous = row.id;
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new AuthError('protocol');
    if (cursor) seen.add(cursor);
  } while (cursor);
  if (dropBefore) throw new AuthError('conflict');
  return { before_id: previous, after_id: null };
}
export async function planBoardMove(
  s: Scope,
  source: Issue,
  status: string,
  dropBefore: string | null,
  current: () => boolean
) {
  if (source.projectId !== s.projectId || !source.revision || dropBefore === source.id)
    throw new AuthError('request');
  const [member, board, fresh] = await Promise.all([
    readPreviewMember(s.connection, s.workspace, s.userId),
    readProjectBoard(s.connection, s.workspace, s.projectId),
    getIssue(s.connection, s.workspace, source.id, s.projectId),
  ]);
  if (!['member', 'owner', 'admin'].includes(member.role)) throw new AuthError('forbidden');
  if (
    fresh.revision !== source.revision ||
    fresh.status !== source.status ||
    !board.groups.some((g) => g.status === status)
  )
    throw new AuthError('conflict');
  active(current);
  const anchors = await pageOrder(s, status, source.id, dropBefore, current);
  const handoff =
    status !== fresh.status ? await previewStatus(s.connection, s.workspace, fresh, status) : undefined;
  active(current);
  return { source: fresh, status, dropBefore, anchors, handoff };
}
export async function commitBoardMove(s: Scope, plan: BoardMove, current: () => boolean) {
  const fresh = await planBoardMove(s, plan.source, plan.status, plan.dropBefore, current);
  if (JSON.stringify(fresh) !== JSON.stringify(plan)) throw new AuthError('conflict');
  active(current);
  const result = readIssue(
    object(
      await s.connection.request(issuePath(plan.source.id) + '/move', 'POST', s.workspace.slug, {
        ...plan.anchors,
        expected_revision: plan.source.revision,
        ...(plan.status !== plan.source.status && { status: plan.status }),
      })
    ),
    s.workspace
  );
  if (result.id !== plan.source.id || result.projectId !== s.projectId || result.status !== plan.status)
    throw new AuthError('protocol');
  const saved = await getIssue(s.connection, s.workspace, result.id, s.projectId);
  if (saved.status !== plan.status) throw new AuthError('conflict');
  return saved;
}
