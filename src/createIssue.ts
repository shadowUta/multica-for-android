import { AuthError, object } from './auth.ts';
import { issuePath, readIssue, type Issue } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { assertWorkspace, requiredString, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type IssueDraft = { title: string; description: string; projectId: string };
type Project = { id: string; title: string; workflowId: string };
type ProjectOption = Project & { available: boolean };
type Scope = { connection: WorkspaceConnection; workspace: Workspace; userId: string };
type LocalScope = Scope & { storage: SessionStorage; key: string };
export type CreationAttempt = IssueDraft & { beforeNumber: number };

const active = new Set<string>();
const rejectedStatuses = new Set([400, 401, 403, 404, 409, 422, 429]);

function pathId(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return id;
}

async function creationRole({ connection, workspace, userId }: Scope) {
  const result = await connection.request('/api/workspaces/' + pathId(workspace.id) + '/members');
  const member = rows(result).find((row) => row.user_id === userId);
  if (!member) return 'unknown';
  assertWorkspace(member, workspace);
  switch (member.role) {
    case 'owner':
    case 'admin':
    case 'member': return 'member';
    case 'guest': return 'guest';
    default: return 'unknown';
  }
}

function readProject(row: Record<string, unknown>, workspace: Workspace): Project {
  assertWorkspace(row, workspace);
  if (row.workflow_id !== null && typeof row.workflow_id !== 'string') throw new AuthError('protocol');
  return { id: pathId(requiredString(row.id)), title: requiredString(row.title), workflowId: textField(row.workflow_id) };
}

async function workflows({ connection, workspace }: Scope) {
  const result = object(await connection.request('/api/issue-workflows', 'GET', workspace.slug));
  const startsWithoutAssignment = new Map<string, boolean>();
  for (const row of rows(result.workflows)) {
    assertWorkspace(row, workspace);
    const todo = rows(row.steps).find((step) => step.status_key === 'todo');
    const available = !!todo && object(todo.handler).type === 'none';
    startsWithoutAssignment.set(requiredString(row.id), available);
    if (row.is_default === true) startsWithoutAssignment.set('', available);
  }
  return startsWithoutAssignment;
}

export async function loadCreateOptions(scope: Scope) {
  const role = await creationRole(scope);
  if (role !== 'member') return { role, projects: [] as ProjectOption[], projectError: false };

  const { connection, workspace } = scope;
  try {
    const [result, safeStarts] = await Promise.all([
      connection.request('/api/projects', 'GET', workspace.slug),
      workflows(scope),
    ]);
    const data = object(result);
    if (data.has_more !== false) throw new AuthError('protocol');
    const projects = rows(data.projects).filter((row) => row.archived_at == null).map((row) => {
      const project = readProject(row, workspace);
      return { ...project, available: safeStarts.get(project.workflowId) === true };
    });
    return { role, projects, projectError: false };
  } catch (error) {
    if (error instanceof AuthError && error.kind === 'signedOut') throw error;
    return { role, projects: [] as ProjectOption[], projectError: true };
  }
}

function readNumber(row: Record<string, unknown>) {
  if (typeof row.number !== 'number' || !Number.isSafeInteger(row.number) || row.number < 1) {
    throw new AuthError('protocol');
  }
  return row.number;
}

async function recentIssues({ connection, workspace, userId }: Scope) {
  const query = 'limit=100&sort=created_at&direction=desc&creator_id=' + encodeURIComponent(userId);
  const result = object(await connection.request('/api/issues?' + query, 'GET', workspace.slug));
  return rows(result.issues).filter((row) => {
    assertWorkspace(row, workspace);
    return row.creator_type === 'member' && row.creator_id === userId;
  });
}

function matches(row: Record<string, unknown>, scope: Scope, attempt: CreationAttempt) {
  return row.creator_type === 'member' && row.creator_id === scope.userId &&
    (row.project_id === (attempt.projectId || null)) && row.title === attempt.title &&
    textField(row.description) === attempt.description && readNumber(row) > attempt.beforeNumber;
}

async function writeAttempt(storage: SessionStorage, attempt: CreationAttempt | null) {
  try {
    await storage.write(JSON.stringify(attempt));
  } catch {
    throw new AuthError('storage');
  }
}

export async function readCreationAttempt(storage: SessionStorage): Promise<CreationAttempt | null> {
  try {
    const saved = await storage.read();
    const value: unknown = saved === null ? null : JSON.parse(saved);
    if (value === null) return null;
    const { title, description, projectId, beforeNumber } = object(value);
    if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' ||
        typeof projectId !== 'string' || typeof beforeNumber !== 'number' ||
        !Number.isSafeInteger(beforeNumber) || beforeNumber < 0) throw new AuthError('protocol');
    return { title, description, projectId, beforeNumber };
  } catch {
    throw new AuthError('storage');
  }
}

async function exclusively<T>(key: string, action: () => Promise<T>) {
  if (active.has(key)) throw new AuthError('conflict');
  active.add(key);
  try {
    return await action();
  } finally {
    active.delete(key);
  }
}

export function submitIssue(scope: LocalScope, draft: IssueDraft, foreground: () => boolean) {
  return exclusively(scope.key, async (): Promise<{ issue: Issue } | { attempt: CreationAttempt }> => {
    const { connection, workspace, storage } = scope;
    const pending = await readCreationAttempt(storage);
    if (pending) return { attempt: pending };
    if (!draft.title.trim() || /\0/.test(draft.title + draft.description)) throw new AuthError('request');
    const before = await recentIssues(scope);
    if (await creationRole(scope) !== 'member') throw new AuthError('forbidden');
    if (draft.projectId) {
      const raw = object(await connection.request('/api/projects/' + pathId(draft.projectId), 'GET', workspace.slug));
      const project = readProject(raw, workspace);
      if (project.id !== draft.projectId || raw.archived_at != null ||
          (await workflows(scope)).get(project.workflowId) !== true) throw new AuthError('request');
    }
    if (!foreground()) throw new AuthError('request');
    const attempt = { ...draft, beforeNumber: Math.max(0, ...before.map(readNumber)) };
    await writeAttempt(storage, attempt);
    if (!foreground()) {
      await writeAttempt(storage, null);
      throw new AuthError('request');
    }

    let issue: Issue;
    try {
      const response = object(await connection.request('/api/issues', 'POST', workspace.slug, {
        title: draft.title,
        ...(draft.description !== '' && { description: draft.description }),
        ...(draft.projectId !== '' && { project_id: draft.projectId }),
      }));
      issue = readIssue(response, workspace);
      pathId(issue.id);
      if (!matches(response, scope, attempt)) return { attempt };
    } catch (error) {
      if (error instanceof AuthError && error.http && rejectedStatuses.has(error.http.status)) {
        await writeAttempt(storage, null);
        throw error;
      }
      return { attempt };
    }

    // If clearing secure storage fails, the saved attempt can still be reconciled.
    await writeAttempt(storage, null).catch(() => {});
    return { issue };
  });
}

export async function findCreationCandidates(scope: Scope, attempt: CreationAttempt) {
  // The list intentionally omits full descriptions. Confirm candidates through
  // the scoped detail endpoint and leave attribution to the person who submitted.
  const recent = await recentIssues(scope);
  const possible = recent.filter((row) => row.title === attempt.title && readNumber(row) > attempt.beforeNumber);
  const candidates = await Promise.all(possible.map(async (row) => {
    const id = pathId(requiredString(row.id));
    try {
      const detail = object(await scope.connection.request(issuePath(id), 'GET', scope.workspace.slug));
      const issue = readIssue(detail, scope.workspace);
      if (issue.id !== id) throw new AuthError('protocol');
      return matches(detail, scope, attempt) ? issue : undefined;
    } catch (error) {
      if (error instanceof AuthError && error.kind === 'missing') return undefined;
      throw error;
    }
  }));
  return candidates.filter((issue): issue is Issue => !!issue);
}

export function finishCreationAttempt(scope: LocalScope, expected: CreationAttempt, issueId?: string) {
  return exclusively(scope.key, async () => {
    const saved = await readCreationAttempt(scope.storage);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(expected)) throw new AuthError('conflict');
    const candidates = await findCreationCandidates(scope, saved);
    const issue = candidates.find((candidate) => candidate.id === issueId);
    if (issueId ? !issue : candidates.length !== 0) throw new AuthError('conflict');
    await writeAttempt(scope.storage, null);
    return issue;
  });
}
