import { AuthError, object } from './auth.ts';
import type { IssueWriteScope } from './issueMutations.ts';
import { getIssue, issuePath, type Issue } from './issues.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, pathId } from './workspaces.ts';

type Creator = Pick<Issue, 'creatorId' | 'creatorType'>;
export type DeletionResult = 'deleted' | 'unavailable' | 'present' | 'uncertain';

export async function mayDeleteIssue(scope: IssueWriteScope, creator: Creator) {
  const { workspace, connection, userId } = scope;
  const { role } = await readPreviewMember(connection, workspace, userId);
  if (role === 'admin' || role === 'owner') return true;
  if (role !== 'member' || !userId || !creator.creatorId) return false;
  if (creator.creatorType === 'member') return creator.creatorId === userId;
  if (creator.creatorType !== 'agent') return false;
  const agent = object(await connection.request('/api/agents/' + pathId(creator.creatorId), 'GET', workspace.slug));
  assertWorkspace(agent, workspace);
  if (agent.id !== creator.creatorId) throw new AuthError('protocol');
  return agent.owner_id === userId;
}

export async function checkIssueDeletion(scope: IssueWriteScope, id: string): Promise<DeletionResult> {
  try {
    await getIssue(scope.connection, scope.workspace, id);
    return 'present';
  } catch (error) {
    if (error instanceof AuthError && (error.kind === 'missing' || error.kind === 'forbidden')) return 'unavailable';
    return 'uncertain';
  }
}

export async function deleteReviewedIssue(scope: IssueWriteScope, reviewed: Issue, current: () => boolean): Promise<DeletionResult> {
  const { workspace, connection } = scope;
  const issue = await getIssue(connection, workspace, reviewed.id);
  if (issue.projectId !== reviewed.projectId || issue.revision !== reviewed.revision || issue.title !== reviewed.title ||
      issue.identifier !== reviewed.identifier || issue.creatorId !== reviewed.creatorId || issue.creatorType !== reviewed.creatorType) {
    throw new AuthError('conflict');
  }
  if (!await mayDeleteIssue(scope, issue)) throw new AuthError('forbidden');
  if (!current()) throw new AuthError('sessionChange');
  try {
    if (await connection.request(issuePath(issue.id), 'DELETE', workspace.slug) === null) return 'deleted';
  } catch (error) {
    if (error instanceof AuthError && (['signedOut', 'sessionChange', 'forbidden', 'missing', 'rateLimit', 'conflict', 'request'].includes(error.kind) ||
        error.http && error.http.status >= 400 && error.http.status < 500)) throw error;
  }
  // After a lost response, visibility alone cannot prove who deleted the issue.
  return current() ? checkIssueDeletion(scope, issue.id) : 'uncertain';
}
