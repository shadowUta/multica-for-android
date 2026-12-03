import { AuthError, object, type PickedAttachment } from './auth.ts';
import { dispatchKey } from './dispatch.ts';
import { readChatPage, readChatSession, type ChatCursor } from './personal.ts';
import { pendingTurns } from './chatTurns.ts';
import type { SessionStorage } from './session.ts';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const receiptExists = 'submission_id was already accepted with a different payload';
const inFlight = new Set<string>();
export const chatMessageLimit = 8_000;
export class ChatFileAccessUnconfirmed extends Error {}

export function allowsChatDelivery(workspaceId: string, sessionId: string) {
  return uuid.test(workspaceId) && uuid.test(sessionId);
}

type ViewDenial = 'forbidden' | 'missing';
type ChatScope = {
  origin: string;
  workspace: WorkspaceScope;
  userId: string;
  sessionId: string;
  connection: WorkspaceConnection;
  storageFor: (key: string) => SessionStorage;
  onViewDenied?: (kind: ViewDenial) => void;
};
export type ChatAttempt = { id: string; fingerprint?: string; receiptMissing: boolean; attachmentIds?: string[]; attachmentNames?: string[]; draftVersion?: string; steerHead?: string };
type ClearDraft = (version: string) => Promise<void>;
export type ChatDeliveryResult = 'ready' | 'pending' | 'sent' | 'steered' | 'queued' | 'rejected' | 'receiptMissing' |
  'receiptDenied' | 'invocationDenied' | 'sameText' | 'retryMismatch' | 'legacyPending' | 'attachmentsUnverified' | 'attachmentsMissing';
type Submission = {
  content: string;
  attachmentIds?: string[];
  attachmentNames?: string[];
  createId: () => string;
  fingerprint: (id: string, content: string) => Promise<string>;
  isCurrent: () => boolean;
  newMessage: boolean;
  draftVersion?: string;
  clearDraft?: ClearDraft;
  steerHead?: string;
  reportMode?: boolean;
};

function fileReference(file: { id: string; name: string }) {
  const label = file.name.replace(/[\r\n\u0000]/g, ' ').replace(/[\\[\]!_*~`<>]/g, '\\$&');
  return `[${label}](/api/attachments/${file.id}/download)`;
}

export function messageWithFile(draft: string, file: { id: string; name: string }) {
  return messageWithFiles(draft, [file]);
}

export function messageWithFiles(draft: string, files: { id: string; name: string }[]) {
  if (!validIds(files.map(file => file.id))) throw new AuthError('protocol');
  return [draft.trim(), ...files.map(fileReference)].filter(Boolean).join('\n\n');
}

export function displayChatBody(message: { role: string; kind: string; content: string; attachments: { id: string; name: string }[] }) {
  if (message.kind === 'wakeup') return '定时唤起';
  if (message.kind === 'no_response') return message.content || '未收到回复';
  if (message.role !== 'user' || !message.attachments.length) return message.content;
  const links = new Set(message.attachments.filter(file => uuid.test(file.id)).map(fileReference));
  const parts = message.content.split('\n\n');
  const tail = parts.slice(-links.size);
  // The server may return attachments in a different order from the submitted message.
  if (links.size === message.attachments.length && tail.length === links.size &&
      new Set(tail).size === links.size && tail.every(part => links.has(part))) {
    return parts.slice(0, -links.size).join('\n\n');
  }
  return message.content;
}

function validIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(id => typeof id === 'string' && uuid.test(id)) &&
    new Set(value).size === value.length;
}

function fingerprintBody(content: string, attachmentIds?: string[]) {
  return attachmentIds?.length ? JSON.stringify([content, [...attachmentIds].sort()]) : content;
}

export function makeChatDelivery({ origin, workspace, userId, sessionId, connection, storageFor, onViewDenied }: ChatScope,
  contentLimit = chatMessageLimit) {
  const key = 'chat.' + dispatchKey(origin, userId, workspace.id, sessionId);
  const storage = storageFor(key);
  const path = '/api/chat/sessions/' + sessionId + '/messages';
  const target = { kind: 'chat' as const, id: sessionId };

  function assertAllowed() {
    if (!allowsChatDelivery(workspace.id, sessionId)) throw new AuthError('forbidden');
  }

  async function load(): Promise<ChatAttempt[]> {
    assertAllowed();
    try {
      const raw = await storage.read();
      const value: unknown = raw === null ? null : JSON.parse(raw);
      if (value === null) return [];
      const row = object(value);
      if (row.scope !== key) throw new AuthError('storage');
      // Versions 0.4.18 and 0.4.19 stored only the original submission ID.
      if (typeof row.id === 'string' && uuid.test(row.id)) return [{ id: row.id, receiptMissing: false }];
      if (!Array.isArray(row.attempts)) throw new AuthError('storage');
      const attempts = row.attempts.map((value: unknown) => {
        const { id, fingerprint, receiptMissing, attachmentIds, attachmentNames, draftVersion, steerHead } = object(value);
        if (typeof id !== 'string' || !uuid.test(id) || typeof receiptMissing !== 'boolean' ||
            (fingerprint !== undefined && (typeof fingerprint !== 'string' || !digest.test(fingerprint))) ||
            (draftVersion !== undefined && (typeof draftVersion !== 'string' || !uuid.test(draftVersion))) ||
            (steerHead !== undefined && (typeof steerHead !== 'string' || !uuid.test(steerHead))) ||
            (attachmentIds !== undefined && (!validIds(attachmentIds) || !attachmentIds.length)) ||
            (attachmentNames !== undefined && (!Array.isArray(attachmentNames) || !Array.isArray(attachmentIds) ||
              attachmentIds.length !== attachmentNames.length || !attachmentNames.every(name => typeof name === 'string' && name.length > 0)))) {
          throw new AuthError('storage');
        }
        return { id, fingerprint, receiptMissing, ...(steerHead ? {steerHead} : {}), ...(draftVersion ? { draftVersion } : {}), ...(attachmentIds ? { attachmentIds } : {}), ...(attachmentNames ? { attachmentNames: attachmentNames as string[] } : {}) };
      });
      if (new Set(attempts.map(({ id }) => id)).size === attempts.length) return attempts;
    } catch {
      // Fail closed if the existing journal cannot be read.
    }
    throw new AuthError('storage');
  }

  async function save(attempts: ChatAttempt[]) {
    try {
      await storage.write(JSON.stringify(attempts.length ? { scope: key, attempts } : null));
    } catch {
      throw new AuthError('storage');
    }
  }

  async function locked(operation: () => Promise<ChatDeliveryResult>): Promise<ChatDeliveryResult> {
    assertAllowed();
    if (inFlight.has(key)) return 'pending';
    inFlight.add(key);
    try {
      return await operation();
    } finally {
      inFlight.delete(key);
    }
  }

  const canAttach = !!connection.uploadAttachment && !!connection.canUploadAttachment?.(workspace, target);

  async function upload(file: PickedAttachment, signal: AbortSignal, current: () => boolean, allowWorkspaceFiles = false) {
    assertAllowed();
    if (!canAttach || !connection.uploadAttachment) throw new AuthError('forbidden');
    const session = await readChatSession(connection, workspace, userId, sessionId);
    if (!session.active || !current() || signal.aborted) throw new AuthError('sessionChange');
    if (!session.privateFiles && !allowWorkspaceFiles) throw new ChatFileAccessUnconfirmed();
    return connection.uploadAttachment(workspace, target, file, signal);
  }

  async function checkSteer(head:string) {
    if(!uuid.test(head))throw new AuthError('request');
    const q=await pendingTurns({workspace,userId,sessionId,connection});
    if(q.head!==head || !q.steer)throw new AuthError('conflict');
  }
  async function submit({ content, attachmentIds, attachmentNames, createId, fingerprint, isCurrent, newMessage, draftVersion, clearDraft, steerHead, reportMode }: Submission) {
    return locked(async () => {
      const attempts = await load();
      if (attempts.some((attempt) => !attempt.fingerprint)) return 'legacyPending';
      if (attempts.length && (!newMessage || attempts.some((attempt) => !attempt.receiptMissing))) return 'pending';
      if (!content.trim() || content.length > contentLimit || content.includes('\0')) throw new AuthError('request');
      if (attachmentIds && (!canAttach || !validIds(attachmentIds) || !attachmentIds.length)) throw new AuthError('request');
      const payload = fingerprintBody(content, attachmentIds);
      for (const attempt of attempts) {
        if (attempt.fingerprint && await fingerprint(attempt.id, payload) === attempt.fingerprint) return 'sameText';
      }

      const session = await readChatSession(connection, workspace, userId, sessionId).catch((cause: unknown) => {
        if (cause instanceof AuthError && (cause.kind === 'forbidden' || cause.kind === 'missing')) onViewDenied?.(cause.kind);
        throw cause;
      });
      if (!session.active) return 'rejected';
      if(steerHead)await checkSteer(steerHead);
      if (!isCurrent()) return 'ready';
      const id = createId();
      if (!uuid.test(id) || attempts.some((attempt) => attempt.id === id)) throw new AuthError('storage');
      const contentFingerprint = await fingerprint(id, payload);
      if (!digest.test(contentFingerprint)) throw new AuthError('storage');
      if (!isCurrent()) return 'ready';
      if (attachmentNames && (!attachmentIds || attachmentNames.length !== attachmentIds.length ||
          attachmentNames.some(name => !name))) throw new AuthError('request');
      const files = attachmentIds ? { attachmentIds, ...(attachmentNames ? { attachmentNames } : {}) } : {};
      await save([...attempts, { id, fingerprint: contentFingerprint, receiptMissing: false, ...files, ...(draftVersion ? {draftVersion} : {}), ...(steerHead?{steerHead}:{}) }]);
      if (!isCurrent()) {
        await save(attempts);
        return 'ready';
      }
      return sendRecorded(id, content, attachmentIds, attempts, false, draftVersion, clearDraft, steerHead, reportMode);
    });
  }

  async function retry(id: string, draft: string, fingerprint: Submission['fingerprint'], isCurrent: () => boolean, clearDraft?: ClearDraft) {
    return locked(async () => {
      const attempts = await load();
      const attempt = attempts.find(entry => entry.id === id);
      if (!attempt?.receiptMissing || !attempt.fingerprint || !isCurrent()) return 'pending';
      if (attempt.attachmentIds && !attempt.attachmentNames) return 'legacyPending';
      const files = (attempt.attachmentIds ?? []).map((id, i) => ({ id, name: attempt.attachmentNames![i] }));
      const content = messageWithFiles(draft, files);
      if (await fingerprint(id, fingerprintBody(content, attempt.attachmentIds)) !== attempt.fingerprint) return 'retryMismatch';
      const session = await readChatSession(connection, workspace, userId, sessionId);
      if (!session.active || !isCurrent()) return 'pending';
      if(attempt.steerHead){await checkSteer(attempt.steerHead);if(!isCurrent())return 'pending';}
      await save(attempts.map(entry => entry === attempt ? { ...entry, receiptMissing: false } : entry));
      if (!isCurrent()) { await save(attempts); return 'pending'; }
      return sendRecorded(id, content, attempt.attachmentIds, attempts.filter(entry => entry !== attempt), true, attempt.draftVersion, clearDraft, attempt.steerHead);
    });
  }

  async function sendRecorded(id: string, content: string, attachmentIds: string[] | undefined,
    remaining: ChatAttempt[], retrying: boolean, draftVersion?: string, clearDraft?: ClearDraft, steerHead?:string, reportMode=false): Promise<ChatDeliveryResult> {
      let outcome:ChatDeliveryResult='sent';
      try {
        const receipt = object(await connection.request(path, 'POST', workspace.slug, { content, submission_id: id,
          ...(attachmentIds && { attachment_ids: attachmentIds }),...(steerHead && {steer:true}) }));
        if (typeof receipt.message_id !== 'string' || !uuid.test(receipt.message_id) ||
            typeof receipt.task_id !== 'string' || !uuid.test(receipt.task_id) ||
            receipt.supports_queue !== true || typeof receipt.queued !== 'boolean') return 'pending';
        if(reportMode)outcome=receipt.steered===true?'steered':receipt.queued?'queued':'sent';
        if (attachmentIds) {
          const bound = receipt.attachment_ids;
          if (!validIds(bound) || bound.some(id => !attachmentIds.includes(id))) return 'pending';
          if (bound.length !== attachmentIds.length) {
            if (draftVersion) await clearDraft?.(draftVersion);
            await save(remaining);
            return 'attachmentsMissing';
          }
        }
      } catch (cause) {
        const access = chatAccessDenial(cause);
        if (access === 'forbidden' || access === 'missing') onViewDenied?.(access);
        if (!access && !chatSendRejected(cause)) return 'pending';
        if (retrying) return access ? 'receiptDenied' : 'pending';
        await save(remaining);
        return access === 'invocationDenied' ? access : 'rejected';
      }
      if (draftVersion) await clearDraft?.(draftVersion);
      await save(remaining);
      return outcome;
  }

  async function reconcile(id: string, isCurrent: () => boolean, fingerprint?: Submission['fingerprint'], clearDraft?: ClearDraft) {
    return locked(async () => {
      const attempts = await load();
      const attempt = attempts.find((entry) => entry.id === id);
      if (!attempt) return 'ready';
      if (!isCurrent()) return 'pending';
      try {
        // The fixed server checks authorization and the original receipt first.
        // An empty probe cannot enqueue a turn if the ID has no receipt.
        await connection.request(path, 'POST', workspace.slug, { content: '', submission_id: id });
      } catch (cause) {
        const error = chatError(cause);
        if (error?.status === 409 && error.message === receiptExists) {
          let result: ChatDeliveryResult = 'sent';
          if (attempt.attachmentIds) {
            // A conflicting empty probe proves that the message was accepted, but not which files were bound.
            // Only an authorized transcript row matching the original body and file IDs proves the binding.
            result = 'attachmentsUnverified';
            let cursor: ChatCursor | undefined;
            const visited = new Set<string>();
            do {
              const page = await readChatPage(connection, workspace, userId, sessionId, cursor).catch((cause: unknown) => {
                if (cause instanceof AuthError && (cause.kind === 'forbidden' || cause.kind === 'missing')) onViewDenied?.(cause.kind);
                throw cause;
              });
              if (!isCurrent()) return 'pending';
              for (const message of page.messages) {
                const payload = fingerprintBody(message.content, attempt.attachmentIds);
                if (message.role !== 'user' || !fingerprint || await fingerprint(id, payload) !== attempt.fingerprint) continue;
                const bound = message.attachments.map(file => file.id);
                result = attempt.attachmentIds.every(fileId => bound.includes(fileId)) ? 'sent' : 'attachmentsMissing';
                break;
              }
              cursor = page.next;
              if (cursor && visited.has(cursor.id)) throw new AuthError('protocol');
              if (cursor) visited.add(cursor.id);
            } while (result === 'attachmentsUnverified' && cursor && isCurrent());
            if (result === 'attachmentsUnverified') return result;
          }
          if (attempt.draftVersion) await clearDraft?.(attempt.draftVersion);
          await save(attempts.filter((entry) => entry.id !== id));
          return result;
        }
        if (error?.status === 400 && error.message === 'content is required') {
          if (attempt.draftVersion) await clearDraft?.(attempt.draftVersion);
          if (!attempt.receiptMissing) {
            await save(attempts.map((entry) => entry.id === id ? { ...entry, receiptMissing: true } : entry));
          }
          return 'receiptMissing';
        }
        const access = chatAccessDenial(cause);
        if (access === 'forbidden' || access === 'missing') onViewDenied?.(access);
        if (access || (cause instanceof AuthError && cause.kind === 'signedOut')) return 'receiptDenied';
      }
      return 'pending';
    });
  }

  return { load, submit, reconcile, retry, canAttach, upload };
}

function chatAccessDenial(cause: unknown): ViewDenial | 'invocationDenied' | undefined {
  if (!(cause instanceof AuthError)) return undefined;
  if (cause.kind === 'missing') return 'missing';
  if (cause.kind === 'forbidden') {
    return chatError(cause)?.reason === 'invocation_not_allowed' ? 'invocationDenied' : 'forbidden';
  }
  return undefined;
}

function chatError(cause: unknown) {
  if (!(cause instanceof AuthError) || !cause.http) return undefined;
  const { status, body } = cause.http;
  if (!body || typeof body !== 'object' || !('error' in body) || typeof body.error !== 'string') return undefined;
  const reason = 'reason_code' in body ? body.reason_code : undefined;
  return { status, message: body.error, reason };
}

function chatSendRejected(cause: unknown) {
  const error = chatError(cause);
  if (!error) return false;
  const { status, message, reason } = error;
  return status === 401 ||
    (status === 400 && ['chat session is archived', 'content is required'].includes(message)) ||
    (status === 409 && (['chat session is archived', 'chat agent is archived', 'chat agent has no runtime'].includes(message) ||
      typeof reason === 'string'));
}
