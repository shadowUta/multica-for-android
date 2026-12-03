import { AuthError, object } from './auth.ts';
import { issuePath, readIssue, type Issue } from './issues.ts';
import { fieldBody, type IssueFields } from './issueMutations.ts';
import { extraFields, type CreationExtras } from './issueCreationFields.ts';
import { getProject } from './projects.ts';
import type { SessionStorage } from './session.ts';
import { assertWorkspace, requiredString, rows, textField, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type IssueDraft = { title: string; description: string } & IssueFields & CreationExtras;
type Scope = { connection: WorkspaceConnection; workspace: Workspace; userId: string };
type LocalScope = Scope & { storage: SessionStorage; key: string };
// An upgrade can retain a pending project creation from 0.3.6.
export type CreationAttempt = IssueDraft & { projectId: string; beforeNumber: number };

const active = new Set<string>();
const rejectedStatuses = new Set([400, 401, 403, 404, 409, 422, 429]);
const recoveryPageSize = 100;

function pathId(id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new AuthError('protocol');
  return id;
}

export async function creationRole({ connection, workspace, userId }: Scope) {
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

function readNumber(row: Record<string, unknown>) {
  if (typeof row.number !== 'number' || !Number.isSafeInteger(row.number) || row.number < 1) {
    throw new AuthError('protocol');
  }
  return row.number;
}

async function readCreationPage({ connection, workspace, userId }: Scope, offset: number) {
  const query = `limit=${recoveryPageSize}&offset=${offset}&sort=created_at&direction=desc&creator_id=` +
    encodeURIComponent(userId);
  const result = object(await connection.request('/api/issues?' + query, 'GET', workspace.slug));
  const { total } = result;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) throw new AuthError('protocol');
  const entries = rows(result.issues).map((row) => {
    assertWorkspace(row, workspace);
    if (row.creator_id !== userId) throw new AuthError('protocol');
    return { row, id: pathId(requiredString(row.id)), number: readNumber(row) };
  });
  return { entries, total };
}

function isNewForMember(row: Record<string, unknown>, scope: Scope, attempt: CreationAttempt) {
  return row.creator_type === 'member' && row.creator_id === scope.userId &&
    readNumber(row) > attempt.beforeNumber;
}

function matchesDraft(row: Record<string, unknown>, attempt: CreationAttempt) {
  return row.project_id === (attempt.projectId || null) && row.title === attempt.title;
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
    if (!draft.title.trim() || /\0/.test(draft.title + draft.description)) {
      throw new AuthError('request');
    }
    const fields = {...fieldBody(draft),...extraFields(draft)};
    if (await creationRole(scope) !== 'member') throw new AuthError('forbidden');
    if (draft.projectId) await getProject(connection, workspace, draft.projectId);
    const before = await readCreationPage(scope, 0);
    if (before.entries.length !== Math.min(recoveryPageSize, before.total)) throw new AuthError('protocol');
    if (!foreground()) throw new AuthError('request');
    const attempt = {
      title: draft.title, description: draft.description, projectId: draft.projectId ?? '',
      beforeNumber: Math.max(0, ...before.entries.map((entry) => entry.number)),
    };
    await writeAttempt(storage, attempt);
    if (!foreground()) {
      await writeAttempt(storage, null);
      throw new AuthError('request');
    }

    let issue: Issue;
    try {
      const response = object(await connection.request('/api/issues', 'POST', workspace.slug, {
        ...fields,
        title: draft.title,
        ...(draft.description !== '' && { description: draft.description }),
      }));
      issue = readIssue(response, workspace);
      pathId(issue.id);
      if (!isNewForMember(response, scope, attempt) || !matchesDraft(response, attempt) ||
          textField(response.description) !== draft.description) return { attempt };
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
  const first = await readCreationPage(scope, 0);
  const candidates: Issue[] = [];
  const seen = new Set<string>();
  let complete = true;
  for (let offset = 0; offset <= first.total; offset += recoveryPageSize) {
    const page = offset === 0 ? first : await readCreationPage(scope, offset);
    if (page.total !== first.total || page.entries.length !== Math.min(recoveryPageSize, first.total - offset)) {
      return { candidates, complete: false };
    }
    for (const { row, id } of page.entries) {
      if (seen.has(id)) return { candidates, complete: false };
      seen.add(id);
      if (!isNewForMember(row, scope, attempt) || !matchesDraft(row, attempt)) continue;
      try {
        // A description can change between creation and read-back.
        const match = await readCreationCandidate(scope, attempt, id);
        if (match) candidates.push(match);
        else complete = false;
      } catch (error) {
        if (!(error instanceof AuthError) || error.kind !== 'missing') throw error;
        complete = false;
      }
    }
    if (seen.size >= first.total) break;
  }
  if (complete && first.total > recoveryPageSize) {
    const latest = await readCreationPage(scope, 0);
    complete = latest.total === first.total && latest.entries.length === first.entries.length &&
      latest.entries.every((entry, index) => entry.id === first.entries[index].id);
  }
  return { candidates, complete };
}

async function readCreationCandidate(scope: Scope, attempt: CreationAttempt, reference: string, byIdentifier = false) {
  const detail = object(await scope.connection.request(issuePath(reference), 'GET', scope.workspace.slug));
  const issue = readIssue(detail, scope.workspace);
  if (byIdentifier ? issue.identifier.toUpperCase() !== reference : issue.id !== reference) {
    throw new AuthError('protocol');
  }
  pathId(issue.id);
  return isNewForMember(detail, scope, attempt) ? issue : undefined;
}

export async function findCreationCandidateByIdentifier(scope: Scope, attempt: CreationAttempt, input: string) {
  const identifier = input.trim().toUpperCase();
  if (!/^[A-Z0-9]+-[0-9]+$/.test(identifier)) throw new AuthError('request');
  return readCreationCandidate(scope, attempt, identifier, true);
}

export function finishCreationAttempt(scope: LocalScope, expected: CreationAttempt, issueId?: string) {
  return exclusively(scope.key, async () => {
    const saved = await readCreationAttempt(scope.storage);
    if (!saved || saved.title !== expected.title || saved.description !== expected.description ||
        saved.projectId !== expected.projectId || saved.beforeNumber !== expected.beforeNumber) {
      throw new AuthError('conflict');
    }
    let issue: Issue | undefined;
    if (issueId) {
      issue = await readCreationCandidate(scope, saved, issueId);
      if (!issue) throw new AuthError('conflict');
    } else {
      const { candidates, complete } = await findCreationCandidates(scope, saved);
      if (!complete || candidates.length) throw new AuthError('conflict');
    }
    await writeAttempt(scope.storage, null);
    return issue;
  });
}
