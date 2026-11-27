import { AuthError, object } from './auth.ts';
import { allowsCommentDelivery } from './commentDeployment.ts';
import { issuePath } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { requiredString, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export type CommentDelivery = {
  origin: string;
  workspace: Workspace;
  connection: WorkspaceConnection;
  userId: string;
  issueId: string;
  issueProjectId: string | null;
  key: string;
  storage: SessionStorage;
};

type Draft = { content: string; parentId: string | null };
type Attempt = Draft & { scope: string; key: string };
const inFlight = new Set<string>();
const validKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const absentReceipt = 'no comment has been posted with this Idempotency-Key';

function receiptPath(scope: CommentDelivery, parentId: Draft['parentId']) {
  return issuePath(scope.issueId) + '/comments/idempotent' +
    (parentId === null ? '' : '?parent_id=' + encodeURIComponent(parentId));
}

function assertAllowed(scope: CommentDelivery) {
  if (!allowsCommentDelivery(scope.origin, scope.workspace.id)) throw new AuthError('forbidden');
}

function validDraft(draft: Draft) {
  return typeof draft.content === 'string' && !!draft.content.trim() &&
    draft.content.length <= 8000 && !draft.content.includes('\0') &&
    (draft.parentId === null || (typeof draft.parentId === 'string' && /^[A-Za-z0-9_-]+$/.test(draft.parentId)));
}

async function save(scope: CommentDelivery, attempt: Attempt | null) {
  try {
    await scope.storage.write(JSON.stringify(attempt));
  } catch {
    throw new AuthError('storage');
  }
}

async function locked<T>(scope: CommentDelivery, operation: () => Promise<T>) {
  assertAllowed(scope);
  if (inFlight.has(scope.key)) throw new AuthError('conflict');
  inFlight.add(scope.key);
  try {
    return await operation();
  } finally {
    inFlight.delete(scope.key);
  }
}

export async function readCommentAttempt(scope: CommentDelivery): Promise<Attempt | null> {
  assertAllowed(scope);
  try {
    const stored = await scope.storage.read();
    const value: unknown = stored === null ? null : JSON.parse(stored);
    if (value === null) return null;
    const item = object(value);
    const attempt = { scope: item.scope, key: item.key, content: item.content, parentId: item.parentId } as Attempt;
    if (attempt.scope !== scope.key || typeof attempt.key !== 'string' ||
        !validKey.test(attempt.key) || !validDraft(attempt)) throw new AuthError('storage');
    return attempt;
  } catch {
    throw new AuthError('storage');
  }
}

export async function verifyCommentMember(scope: CommentDelivery) {
  const { role } = await readPreviewMember(scope.connection, scope.workspace, scope.userId);
  if (role !== 'owner' && role !== 'admin' && role !== 'member') throw new AuthError('forbidden');
}

function readReceipt(response: unknown, scope: CommentDelivery, attempt: Attempt) {
  const row = object(response);
  if (row.issue_id !== scope.issueId || row.author_type !== 'member' || row.author_id !== scope.userId ||
      row.parent_id !== attempt.parentId || row.content !== attempt.content || row.type !== 'comment' ||
      row.deleted_at || (row.workspace_id !== undefined && row.workspace_id !== scope.workspace.id)) {
    throw new AuthError('protocol');
  }
  return requiredString(row.id);
}

export function sendComment(
  scope: CommentDelivery, draft: Draft, makeKey: () => string, prepare: () => Promise<void>, current: () => boolean,
) {
  return locked(scope, async () => {
    if (await readCommentAttempt(scope)) return { kind: 'pending' } as const;
    if (!validDraft(draft)) throw new AuthError('request');
    await prepare();
    if (!current()) throw new AuthError('sessionChange');
    const attempt = { content: draft.content, parentId: draft.parentId, scope: scope.key, key: makeKey() };
    if (!validKey.test(attempt.key)) throw new AuthError('protocol');
    try {
      await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
        scope.workspace.slug, undefined, undefined, attempt.key);
      throw new AuthError('protocol');
    } catch (error) {
      if (!(error instanceof AuthError) || error.kind !== 'missing' ||
          object(error.http?.body).error !== absentReceipt) throw error;
    }
    if (!current()) throw new AuthError('sessionChange');
    await save(scope, attempt);
    if (!current()) {
      await save(scope, null);
      throw new AuthError('sessionChange');
    }

    let id: string;
    try {
      const response = await scope.connection.request(issuePath(scope.issueId) + '/comments', 'POST',
        scope.workspace.slug, { content: attempt.content, parent_id: attempt.parentId }, undefined, attempt.key);
      id = readReceipt(response, scope, attempt);
    } catch {
      // Once a request is attempted, recovery can only read the receipt.
      return { kind: 'pending' } as const;
    }
    await save(scope, null).catch(() => {});
    return { kind: 'sent', id } as const;
  });
}

export function recoverComment(
  scope: CommentDelivery, verifyIssue: () => Promise<void>, current: () => boolean,
) {
  return locked(scope, async () => {
    const attempt = await readCommentAttempt(scope);
    if (!attempt) return undefined;
    await verifyCommentMember(scope);
    await verifyIssue();
    if (!current()) throw new AuthError('sessionChange');
    let replayed = false;
    const response = await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
      scope.workspace.slug, undefined, (headers) => { replayed = headers?.get('Idempotent-Replayed') === 'true'; }, attempt.key);
    if (!replayed) throw new AuthError('protocol');
    const id = readReceipt(response, scope, attempt);
    await verifyIssue();
    if (!current()) throw new AuthError('sessionChange');
    await save(scope, null);
    return id;
  });
}
