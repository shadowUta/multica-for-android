import { AuthError, object } from './auth.ts';
import { getIssue, issuePath, readIssue, type Issue } from './issues.ts';
import { getProject } from './projects.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { assertWorkspace, readAgent, requiredString, rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type IssueWriteScope = { workspace: Workspace; connection: WorkspaceConnection; userId: string };
export type Choice = { id: string; name: string };
export type Assignee = Choice & { type: 'member' | 'agent' | 'squad' };
export type IssueFields = { projectId?: string; status?: string; priority?: string; assignee?: Assignee | null };
export const priorities = { none: '无优先级', low: '低', medium: '中', high: '高', urgent: '紧急' };

export function fieldBody(fields: IssueFields) {
  const { projectId, status, priority, assignee } = fields;
  if (priority && !Object.hasOwn(priorities, priority)) throw new AuthError('request');
  if (assignee && (!['member', 'agent', 'squad'].includes(assignee.type) || !/^[a-zA-Z0-9_-]+$/.test(assignee.id))) {
    throw new AuthError('request');
  }
  return {
    ...(projectId !== undefined && { project_id: projectId || null }),
    ...(status && { status }), ...(priority && { priority }),
    ...(assignee !== undefined && { assignee_type: assignee?.type ?? null, assignee_id: assignee?.id ?? null }),
  };
}

export async function listAssignees({ connection, workspace, userId }: IssueWriteScope, type: Assignee['type']): Promise<Assignee[]> {
  if (type === 'member') {
    const directory = await readPreviewMember(connection, workspace, userId);
    return [...directory.names].filter(([id]) => !!id).map(([id, name]) => ({ type, id, name: name || id }));
  }
  const list = rows(await connection.request(type === 'agent' ? '/api/agents' : '/api/squads', 'GET', workspace.slug));
  if (type === 'agent') return list.filter((row) => !row.archived_at).map((row) => readAgent(row, workspace, userId))
    .map(({ id, name }) => ({ type, id, name }));
  return list.filter((row) => !row.archived_at).map((row) => {
    assertWorkspace(row, workspace);
    return { type, id: requiredString(row.id), name: requiredString(row.name) };
  });
}

export type IssueEdits = IssueFields & { title?: string; description?: string };

function matches(issue: Issue, edits: IssueEdits) {
  return (edits.title === undefined || issue.title === edits.title) &&
    (edits.description === undefined || (issue.description ?? '') === edits.description) &&
    (edits.status === undefined || issue.status === edits.status) &&
    (edits.priority === undefined || issue.priority === edits.priority) &&
    (edits.projectId === undefined || (issue.projectId ?? '') === edits.projectId) &&
    (edits.assignee === undefined || issue.assignmentKnown && issue.assigneeId === (edits.assignee?.id ?? '') &&
      issue.assigneeType === (edits.assignee?.type ?? ''));
}

export class UnconfirmedIssueChange extends Error {}

export async function updateIssue(scope: IssueWriteScope, base: Issue, edits: IssueEdits, current: () => boolean) {
  const { workspace, connection, userId } = scope;
  if (!base.revision || !Object.keys(edits).length || edits.title !== undefined && !edits.title.trim() ||
      /\0/.test((edits.title ?? '') + (edits.description ?? ''))) throw new AuthError('request');
  const body = { ...fieldBody(edits), expected_revision: base.revision,
    ...(edits.title !== undefined && { title: edits.title, title_base: base.title }),
    ...(edits.description !== undefined && { description: edits.description, description_base: base.description ?? '' }),
  };
  const member = await readPreviewMember(connection, workspace, userId);
  if (!['member', 'admin', 'owner'].includes(member.role)) throw new AuthError('forbidden');
  if (edits.projectId) await getProject(connection, workspace, edits.projectId);
  const before = await getIssue(connection, workspace, base.id, base.projectId ?? null);
  if (before.revision !== base.revision) throw new AuthError('conflict');
  if (!current()) throw new AuthError('sessionChange');
  if (matches(before, edits)) return before;

  try {
    const receipt = readIssue(object(await connection.request(issuePath(base.id), 'PUT', workspace.slug, body)), workspace);
    if (receipt.id !== base.id || (receipt.revision ?? 0) <= base.revision) throw new AuthError('protocol');
  } catch (error) {
    if (error instanceof AuthError && (error.http || ['forbidden', 'signedOut', 'missing', 'sessionChange', 'conflict'].includes(error.kind))) throw error;
    // The request may have committed. Only read the resource to reconcile the result.
  }
  if (!current()) throw new AuthError('sessionChange');
  let refreshed: Issue;
  try {
    refreshed = await getIssue(connection, workspace, base.id);
  } catch (error) {
    if (error instanceof AuthError && ['forbidden', 'missing', 'signedOut'].includes(error.kind)) throw error;
    throw new UnconfirmedIssueChange();
  }
  const expectedProject = edits.projectId ?? base.projectId ?? '';
  if (!current()) throw new AuthError('sessionChange');
  if ((refreshed.projectId ?? '') !== expectedProject || (refreshed.revision ?? 0) <= base.revision || !matches(refreshed, edits)) {
    throw new UnconfirmedIssueChange();
  }
  return refreshed;
}
