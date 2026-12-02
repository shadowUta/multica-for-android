import { AuthError, object } from './auth.ts';
import { assertWorkspace, requiredString, rows, type Workspace, type WorkspaceConnection } from './workspaces.ts';

const projectPageSize = 30;

export function readProject(row: Record<string, unknown>, workspace: Workspace) {
  assertWorkspace(row, workspace);
  const id = requiredString(row.id);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return {
    id, title: requiredString(row.title), private: row.visibility === 'private',
    description: typeof row.description === 'string' ? row.description.trim() : undefined,
    workflowId: row.workflow_id == null ? undefined : requiredString(row.workflow_id),
  };
}

export async function listProjects(connection: WorkspaceConnection, workspace: Workspace, offset: number) {
  const result = object(await connection.request(
    `/api/projects?limit=${projectPageSize}&offset=${offset}`, 'GET', workspace.slug,
  ));
  const projects = rows(result.projects).map((row) => readProject(row, workspace));
  const { total, has_more: hasMore } = result;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
      hasMore !== (offset + projects.length < total) || (hasMore && projects.length === 0) ||
      projects.length > projectPageSize || new Set(projects.map((project) => project.id)).size !== projects.length) {
    throw new AuthError('protocol');
  }
  return { projects, total, nextOffset: hasMore ? offset + projects.length : undefined };
}

export async function getProject(connection: WorkspaceConnection, workspace: Workspace, id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  const project = readProject(object(await connection.request('/api/projects/' + id, 'GET', workspace.slug)), workspace);
  if (project.id !== id) throw new AuthError('protocol');
  return project;
}
