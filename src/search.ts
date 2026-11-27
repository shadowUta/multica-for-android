import { AuthError, object } from './auth.ts';
import { issuePath, readIssue } from './issues.ts';
import { readProject } from './projects.ts';
import { rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export const searchPageSize = 20;

export async function searchWorkspace(connection: WorkspaceConnection, workspace: Workspace, query: string, offset: number) {
  const params = `?q=${encodeURIComponent(query)}&limit=${searchPageSize}&offset=${offset}&include_closed=true`;
  const [issueResponse, projectResponse] = await Promise.all([
    connection.request('/api/issues/search' + params, 'GET', workspace.slug),
    connection.request('/api/projects/search' + params + '&include_archived=true', 'GET', workspace.slug),
  ]);
  const issues = rows(object(issueResponse).issues).map((row) => {
    const issue = readIssue(row, workspace);
    issuePath(issue.id);
    return issue;
  });
  const projects = rows(object(projectResponse).projects).map((row) => readProject(row, workspace));
  for (const results of [issues, projects]) {
    if (results.length > searchPageSize || new Set(results.map(({ id }) => id)).size !== results.length) {
      throw new AuthError('protocol');
    }
  }
  return { issues, projects, hasMore: issues.length === searchPageSize || projects.length === searchPageSize };
}
