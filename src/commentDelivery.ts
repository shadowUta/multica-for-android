import { AuthError, object } from './auth.ts';
import { localCommentPath, operationId } from './commentDeployment.ts';
import {
  assertAllowed, readCommentAttempts, replaceCommentAttempts, sameCommentDraft, usesLocalContract, validDraft,
  type CommentAttempt, type Draft,
} from './commentJournal.ts';
import { issuePath } from './issues.ts';
import type { SessionStorage } from './session.ts';
import { readPreviewMember } from './workflowPreviews.ts';
import { requiredString, type Workspace, type WorkspaceConnection } from './workspaces.ts';

export { readCommentAttempts, sameCommentDraft, usesLocalContract, type CommentAttempt } from './commentJournal.ts';

export type CommentDelivery = {
  origin: string;
  workspace: Workspace;
  connection: WorkspaceConnection;
  userId: string;
  issueId: string;
  issueProjectId: string | null;
  key: string;
  storage: SessionStorage;
  submit?: (draft: Draft, key: string) => Promise<unknown>;
};

export function workspaceCommentSubmit(connection: WorkspaceConnection, workspace: Workspace, issueId: string) {
  return (draft: Draft, key: string) => connection.request(issuePath(issueId) + '/comments', 'POST',
    workspace.slug, { content: draft.content, parent_id: draft.parentId,...(draft.steerTaskIds?.length && {steer_task_ids:draft.steerTaskIds}) }, undefined, key);
}

const inFlight = new Set<string>();
const absentReceipt = 'no comment has been posted with this Idempotency-Key';

function receiptPath(scope: CommentDelivery, parentId: Draft['parentId']) {
  return issuePath(scope.issueId) + '/comments/idempotent' +
    (parentId === null ? '' : '?parent_id=' + encodeURIComponent(parentId));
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

export async function verifyCommentMember(scope: CommentDelivery) {
  const { role } = await readPreviewMember(scope.connection, scope.workspace, scope.userId);
  if (role !== 'owner' && role !== 'admin' && role !== 'member') throw new AuthError('forbidden');
}

export async function previewLocalComment(scope: CommentDelivery, draft: Draft, revision: number) {
  if (!usesLocalContract(scope) || !validDraft(draft)) throw new AuthError('forbidden');
  // The discussion's cached list may still be refreshing after an interrupted confirmation.
  if ((await readCommentAttempts(scope)).some((entry) => !entry.denied && sameCommentDraft(entry, draft))) {
    throw new AuthError('conflict');
  }
  const reply = object(await scope.connection.request(localCommentPath + '/preview', 'POST', scope.workspace.slug,
    { kind: 'comment', content: draft.content, parent: draft.parentId }));
  const preview = object(reply.preview);
  const saved = object(preview.draft);
  if (typeof reply.operation !== 'string' || !operationId.test(reply.operation) ||
      preview.issue !== scope.issueId || preview.workspace !== scope.workspace.id ||
      preview.revision !== revision || saved.kind !== 'comment' || saved.content !== draft.content ||
      saved.parent !== draft.parentId || !Array.isArray(preview.queue) || preview.queue.length) throw new AuthError('protocol');
  return reply.operation;
}

async function localResult(scope: CommentDelivery, attempt: CommentAttempt, action: 'confirm' | 'receipt') {
  if (!usesLocalContract(scope) || attempt.previewRevision === undefined) throw new AuthError('forbidden');
  const response = object(await scope.connection.request(localCommentPath + '/' + action + '/' + attempt.key,
    action === 'confirm' ? 'POST' : 'GET', scope.workspace.slug));
  if (response.operation !== attempt.key || response.actor !== scope.userId || response.workspace !== scope.workspace.id ||
      response.issue !== scope.issueId || response.kind !== 'comment' || response.parent !== attempt.parentId ||
      response.content !== attempt.content || response.revision !== attempt.previewRevision + 1) throw new AuthError('protocol');
  return requiredString(response.id);
}

function readReceipt(response: unknown, scope: CommentDelivery, attempt: CommentAttempt) {
  const row = object(response);
  if (row.issue_id !== scope.issueId || row.author_type !== 'member' || row.author_id !== scope.userId ||
      row.parent_id !== attempt.parentId || row.content !== attempt.content || row.type !== 'comment' ||
      row.deleted_at || (row.workspace_id !== undefined && row.workspace_id !== scope.workspace.id)) {
    throw new AuthError('protocol');
  }
  return requiredString(row.id);
}

function verifiedOutcome(scope: CommentDelivery, attempt: CommentAttempt, id: string) {
  return {
    id,
    acknowledge: () => locked(scope, async () => {
      const attempts = await readCommentAttempts(scope);
      const remaining = attempts.filter((entry) => entry.key !== attempt.key);
      if (remaining.length !== attempts.length) await replaceCommentAttempts(scope, remaining, { acknowledged: attempt });
    }),
  };
}

export function sendComment(
  scope: CommentDelivery, draft: Draft, makeKey: () => string, prepare: () => Promise<void>, current: () => boolean,
  preview?: { operation?: string; revision: number; draftVersion?: string },
) {
  return locked(scope, async () => {
    const local = usesLocalContract(scope);
    const submit = scope.submit;
    if (local ? !preview?.operation : !submit) throw new AuthError('forbidden');
    const attempts = await readCommentAttempts(scope);
    if (attempts.some((entry) => !entry.denied && sameCommentDraft(entry, draft))) return { kind: 'pending' } as const;
    if (!validDraft(draft)) throw new AuthError('request');
    if (!current()) throw new AuthError('sessionChange');
    const attempt: CommentAttempt = { content: draft.content, parentId: draft.parentId, scope: scope.key,
      key: local && preview?.operation ? preview.operation : makeKey() };
    if (!operationId.test(attempt.key) || attempts.some((entry) => entry.key === attempt.key)) throw new AuthError('protocol');
    if (preview?.draftVersion) attempt.draftVersion = preview.draftVersion;
    if(!local && draft.steerTaskIds?.length) attempt.steerTaskIds=[...new Set(draft.steerTaskIds)];
    if (local && preview) {
      attempt.previewRevision = preview.revision;
      attempt.draftVersion = preview.draftVersion ?? attempt.key;
    } else {
      try {
        await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
          scope.workspace.slug, undefined, undefined, attempt.key);
        throw new AuthError('protocol');
      } catch (error) {
        if (!(error instanceof AuthError) || error.kind !== 'missing' ||
            object(error.http?.body).error !== absentReceipt) throw error;
      }
    }
    if (!current()) throw new AuthError('sessionChange');
    await prepare();
    if (!current()) throw new AuthError('sessionChange');
    // A fresh explicit confirmation can replace a definitively rejected first send.
    const retained = attempts.filter((entry) => !entry.denied || !sameCommentDraft(entry, draft));
    await replaceCommentAttempts(scope, [...retained, attempt], { sending: attempt });
    if (!current()) {
      await replaceCommentAttempts(scope, attempts);
      throw new AuthError('sessionChange');
    }

    try {
      const id = local ? await localResult(scope, attempt, 'confirm') :
        readReceipt(await submit!({ content: attempt.content, parentId: attempt.parentId,...(attempt.steerTaskIds && {steerTaskIds:attempt.steerTaskIds}) }, attempt.key), scope, attempt);
      // Keep the operation until its view has reconciled the draft. A closed
      // view or killed process can still recover it through the original key.
      return { kind: 'sent', ...verifiedOutcome(scope, attempt, id) } as const;
    } catch (error) {
      if (!local && error instanceof AuthError && error.http) {
        const { status, body } = error.http;
        const reason = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
        // These responses originate before the upstream insert. Keep the editor
        // draft and allow a new preview after the user regains access.
        if ((status === 404 && reason === 'issue not found') || (status === 400 && reason === 'invalid parent comment') ||
            (status === 403 && reason === 'guests cannot mention agents, squads or everyone')) {
          await replaceCommentAttempts(scope, attempts);
          throw error;
        }
      }
      // Only a recognized first-confirm rejection proves this attempt did not commit.
      if (local && error instanceof AuthError && error.http) {
        const body = error.http.body;
        const reason = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
        if (error.http.status === 403 && reason === 'member_required') {
          await replaceCommentAttempts(scope, [...retained, { ...attempt, denied: true }]);
          throw error;
        }
        if ((error.http.status === 409 && (reason === 'preview_expired' || reason === 'preview_changed')) ||
            (error.http.status === 404 && reason === 'parent_unavailable')) {
          await replaceCommentAttempts(scope, attempts);
          if (reason === 'preview_expired') throw new ExpiredCommentPreview('conflict');
          throw error;
        }
      }
      return { kind: 'pending' } as const;
    }
  });
}

export class ExpiredCommentPreview extends AuthError {}

export class ChangedCommentPreview extends AuthError {}

function invalidatedPreview(error: unknown) {
  if (!(error instanceof AuthError) || error.http?.status !== 409) return;
  const body = error.http.body;
  if (!body || typeof body !== 'object' || !('error' in body)) return;
  if (body.error === 'preview_expired') return new ExpiredCommentPreview('conflict', error.http);
  if (body.error === 'preview_changed') return new ChangedCommentPreview('conflict', error.http);
}

export function recoverComment(
  scope: CommentDelivery, key: string, verifyIssue: () => Promise<void>, current: () => boolean,
  action: 'receipt' | 'confirm' = 'receipt',
) {
  return locked(scope, async () => {
    const attempts = await readCommentAttempts(scope);
    const attempt = attempts.find((entry) => entry.key === key);
    if (!attempt) return undefined;
    await verifyCommentMember(scope);
    await verifyIssue();
    if (!current()) throw new AuthError('sessionChange');
    if (usesLocalContract(scope)) {
      // Once retried, even a previously denied first send can have an unknown outcome.
      if (action === 'confirm' && attempt.denied) {
        delete attempt.denied;
        await replaceCommentAttempts(scope, attempts);
        if (!current()) throw new AuthError('sessionChange');
      }
      let id: string;
      try {
        id = await localResult(scope, attempt, action);
      } catch (error) {
        // Confirm returns an existing receipt before checking expiry or a changed snapshot.
        const invalidation = action === 'confirm' && invalidatedPreview(error);
        if (invalidation) {
          await replaceCommentAttempts(scope, attempts.filter((entry) => entry.key !== key));
          throw invalidation;
        }
        throw error;
      }
      await verifyIssue();
      if (!current()) throw new AuthError('sessionChange');
      return verifiedOutcome(scope, attempt, id);
    }
    if (action !== 'receipt') throw new AuthError('forbidden');
    let replayed = false;
    const response = await scope.connection.request(receiptPath(scope, attempt.parentId), 'GET',
      scope.workspace.slug, undefined, (headers) => { replayed = headers?.get('Idempotent-Replayed') === 'true'; }, attempt.key);
    if (!replayed) throw new AuthError('protocol');
    const id = readReceipt(response, scope, attempt);
    await verifyIssue();
    await verifyCommentMember(scope);
    if (!current()) throw new AuthError('sessionChange');
    return verifiedOutcome(scope, attempt, id);
  });
}
