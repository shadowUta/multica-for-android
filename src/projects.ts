import { AuthError, object } from './auth.ts';
import { assertWorkspace, pathId, requiredString, rows, textField, type WorkspaceScope, type WorkspaceConnection } from './workspaces.ts';

const projectPageSize = 30;

export function readProject(row: Record<string, unknown>, workspace: WorkspaceScope) {
  assertWorkspace(row, workspace);
  const progress = row.progress == null ? undefined : object(row.progress);
  return {
    id: pathId(row.id), title: requiredString(row.title), private: row.visibility === 'private',
    description: typeof row.description === 'string' ? row.description.trim() : undefined,
    workflowId: row.workflow_id == null ? undefined : requiredString(row.workflow_id),
    status: textField(row.status), priority: textField(row.priority), archivedAt: textField(row.archived_at),
    startDate: textField(row.start_date), dueDate: textField(row.due_date), leadId: textField(row.lead_id),
    leadType: textField(row.lead_type), updatedAt: textField(row.updated_at), lastActivityAt: textField(row.last_activity_at),
    issueCount: typeof row.issue_count === 'number' ? row.issue_count : undefined,
    progressPercent: typeof progress?.percent === 'number' ? progress.percent : undefined,
  };
}

export async function listProjects(connection: WorkspaceConnection, workspace: WorkspaceScope, offset: number,
  options: { query?: string; archived?: boolean } = {}) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new AuthError('request');
  const query = options.query?.trim();
  const filters = (query ? '&q=' + encodeURIComponent(query) : '') + (options.archived ? '&archived=only' : '');
  const result = object(await connection.request(
    `/api/projects?limit=${projectPageSize}&offset=${offset}${filters}`, 'GET', workspace.slug,
  ));
  const projects = rows(result.projects).map((row) => readProject(row, workspace));
  const { total, has_more: hasMore } = result;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
      hasMore !== (offset + projects.length < total) || (hasMore && projects.length === 0) ||
      projects.length > projectPageSize || new Set(projects.map((project) => project.id)).size !== projects.length ||
      projects.some(project => !!project.archivedAt !== !!options.archived)) {
    throw new AuthError('protocol');
  }
  return { projects, total, nextOffset: hasMore ? offset + projects.length : undefined };
}

export async function getProject(connection: WorkspaceConnection, workspace: WorkspaceScope, id: string) {
  const project = readProject(object(await connection.request('/api/projects/' + pathId(id), 'GET', workspace.slug)), workspace);
  if (project.id !== id) throw new AuthError('protocol');
  return project;
}
