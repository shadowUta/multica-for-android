import { AuthError, object } from './auth.ts';
import { issuePath, type Issue } from './issues.ts';
import { assertWorkspace, requiredString, rows, textField, type Workspace, type WorkspaceScope, type WorkspaceConnection } from './workspaces.ts';

export async function readPreviewMember(connection: WorkspaceConnection, workspace: WorkspaceScope, userId: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(workspace.id)) throw new AuthError('protocol');
  const members = rows(await connection.request(`/api/workspaces/${workspace.id}/members`, 'GET', workspace.slug));
  const viewer = members.filter((member) => member.user_id === userId);
  if (viewer.length !== 1) throw new AuthError('forbidden');
  assertWorkspace(viewer[0], workspace);
  return {
    role: requiredString(viewer[0].role),
    names: new Map(members.filter((row) => row.workspace_id === workspace.id)
      .map((row) => [textField(row.user_id), textField(row.name)])),
  };
}

export async function previewStatus(
  connection: WorkspaceConnection, workspace: Workspace, issue: Issue, status: string,
) {
  const handoff = object(await connection.request(
    issuePath(issue.id) + '/workflow-handoff?status=' + encodeURIComponent(status), 'GET', workspace.slug,
  ));
  if (handoff.from_status !== issue.status || handoff.to_status !== status ||
      typeof handoff.handoff !== 'boolean') throw new AuthError('protocol');
  const handler = handoff.handoff ? {
    type: requiredString(handoff.handler_type), id: requiredString(handoff.handler_id),
  } : undefined;
  // Handoff and trigger preview resolve the workflow independently. Issue
  // revision does not identify the workflow version used by either endpoint.
  return { handler, previousRuns: rows(handoff.previous_runs).length };
}

export async function previewComment(
  connection: WorkspaceConnection, workspace: Workspace, issueId: string, content: string, parentId?: string, editingCommentId?: string,
) {
  const preview = object(await connection.request(issuePath(issueId) + '/comments/trigger-preview',
    'POST', workspace.slug, { content, parent_id: parentId, ...(editingCommentId && { editing_comment_id: editingCommentId }) }));
  return {
    agents: rows(preview.agents).map((row) => ({ id: requiredString(row.id), name: requiredString(row.name) })),
    blocked: preview.blocked === undefined ? 0 : rows(preview.blocked).length,
  };
}
