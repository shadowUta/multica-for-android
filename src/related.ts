import { AuthError, object } from './auth.ts';
import { issuePath, readIssue } from './issues.ts';
import { assertWorkspace, requiredString, rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type Relation = 'children' | 'duplicates';

export async function readRelatedIssues(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, relation: Relation,
) {
  const data = object(await connection.request(issuePath(issueId) + '/' + relation, 'GET', workspace.slug));
  const related = relation === 'children' ? rows(data.issues).map((row) => {
    if (row.parent_issue_id !== issueId) throw new AuthError('protocol');
    return { row, original: false };
  }) : [
    ...(data.duplicate_of == null ? [] : [{ row: object(data.duplicate_of), original: true }]),
    ...rows(data.duplicates).map((row) => ({ row, original: false })),
  ];
  const results = related.map(({ row, original }) => {
    const issue = readIssue(row, workspace);
    issuePath(issue.id);
    if (issue.id === issueId) throw new AuthError('protocol');
    return { ...issue, original };
  });
  if (new Set(results.map(({ id }) => id)).size !== results.length) throw new AuthError('protocol');
  return results;
}

export async function readIssueAttachments(connection: WorkspaceConnection, workspace: Workspace, issueId: string) {
  const data = await connection.request(issuePath(issueId) + '/attachments', 'GET', workspace.slug);
  const attachments = rows(data).map((row) => {
    assertWorkspace(row, workspace);
    const id = requiredString(row.id);
    const size = row.size_bytes;
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || row.issue_id !== issueId ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) throw new AuthError('protocol');
    return { id, size, name: requiredString(row.filename), mime: requiredString(row.content_type) };
  });
  if (new Set(attachments.map(({ id }) => id)).size !== attachments.length) throw new AuthError('protocol');
  return attachments;
}

export type IssueAttachment = Awaited<ReturnType<typeof readIssueAttachments>>[number];
