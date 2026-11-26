import { AuthError, object } from './auth.ts';
import { issuePath, listIssueStatuses, readIssue } from './issues.ts';
import { getProject } from './projects.ts';
import { assertWorkspace, requiredString, rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export const boardPageSize = 20;

function tableQuery(projectId: string) {
  return {
    query: { scope: { kind: 'project', project_id: projectId }, filters: {}, sort: { field: 'position', direction: 'asc' } },
    group: { kind: 'status' },
  };
}

function readCursor(value: unknown) {
  return value === null ? null : requiredString(value);
}

export async function readProjectBoard(connection: WorkspaceConnection, workspace: Workspace, projectId: string) {
  const [workflowsResponse, statuses] = await Promise.all([
    connection.request('/api/issue-workflows', 'GET', workspace.slug),
    listIssueStatuses(connection, workspace),
  ]);
  const groups = new Map<string, { key: string; status: string; count: number }>();
  const visited = new Set<string>();
  let cursor: string | null = null;
  do {
    const result = object(await connection.request('/api/issues/table/groups', 'POST', workspace.slug, {
      ...tableQuery(projectId), page: { limit: 100, cursor },
    }));
    for (const row of rows(result.groups)) {
      const value = object(row.value);
      const status = requiredString(value.status);
      const key = requiredString(row.key);
      const count = row.count;
      if (value.kind !== 'status' || key !== 'status:' + status || groups.has(status) ||
          typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) throw new AuthError('protocol');
      groups.set(status, { key, status, count });
    }
    cursor = readCursor(result.next_cursor);
    if (cursor) {
      if (visited.has(cursor)) throw new AuthError('protocol');
      visited.add(cursor);
    }
  } while (cursor);

  // Table queries narrow hidden projects to zero rows. Check the project
  // itself before treating such a response as an empty board.
  const project = await getProject(connection, workspace, projectId);
  const workflows = rows(object(workflowsResponse).workflows);
  const matches = workflows.filter((row) => project.workflowId ? row.id === project.workflowId : row.is_default === true);
  if (matches.length !== 1) throw new AuthError('protocol');
  const [workflow] = matches;
  assertWorkspace(workflow, workspace);
  if (!Array.isArray(workflow.project_ids) || !workflow.project_ids.includes(projectId)) {
    throw new AuthError('protocol');
  }
  const order = rows(workflow.steps).map((step) => requiredString(step.status_key));
  const names = new Map(statuses.map(({ key, name }) => [key, name]));
  return {
    workflowName: requiredString(workflow.name),
    groups: Array.from(new Set([...order, ...groups.keys()]), (status) => ({
      ...(groups.get(status) ?? { key: 'status:' + status, status, count: 0 }),
      name: names.get(status) ?? status,
    })),
  };
}

export async function readBoardRows(
  connection: WorkspaceConnection, workspace: Workspace, projectId: string,
  group: { key: string; status: string }, cursor: string | null,
) {
  const response = object(await connection.request('/api/issues/table/rows', 'POST', workspace.slug, {
    ...tableQuery(projectId), group_key: group.key, hierarchy: { enabled: false },
    parent_id: null, page: { limit: boardPageSize, cursor },
  }));
  const issues = rows(response.rows).map((row) => {
    const issue = readIssue(object(row.issue), workspace);
    issuePath(issue.id);
    if (issue.projectId !== projectId || issue.status !== group.status) throw new AuthError('protocol');
    return issue;
  });
  const nextCursor = readCursor(response.next_cursor);
  if (response.group_key !== group.key || response.parent_id !== null || response.branch_total !== issues.length ||
      issues.length > boardPageSize || (nextCursor && (!issues.length || nextCursor === cursor)) ||
      new Set(issues.map(({ id }) => id)).size !== issues.length) throw new AuthError('protocol');
  await getProject(connection, workspace, projectId);
  return { issues, nextCursor };
}
