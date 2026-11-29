import { AuthError, object } from './auth.ts';
import { dispatchKey } from './dispatch.ts';
import { readChatSession } from './personal.ts';
import type { SessionStorage } from './session.ts';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces.ts';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest = /^[0-9a-f]{64}$/;
const receiptExists = 'submission_id was already accepted with a different payload';
const inFlight = new Set<string>();
export const chatMessageLimit = 8_000;

export function allowsChatDelivery(origin: string, workspaceId: string) {
  // A default APK has no approved write target.
  return /^https:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && uuid.test(workspaceId) &&
    origin === process.env.EXPO_PUBLIC_AETHERA42_CHAT_ORIGIN &&
    workspaceId === process.env.EXPO_PUBLIC_AETHERA42_CHAT_WORKSPACE;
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
export type ChatAttempt = { id: string; fingerprint?: string; receiptMissing: boolean };
export type ChatDeliveryResult = 'ready' | 'pending' | 'sent' | 'rejected' | 'receiptMissing' |
  'receiptDenied' | 'invocationDenied' | 'sameText' | 'legacyPending';
type Submission = {
  content: string;
  createId: () => string;
  fingerprint: (id: string, content: string) => Promise<string>;
  isCurrent: () => boolean;
  newMessage: boolean;
};

export function makeChatDelivery({ origin, workspace, userId, sessionId, connection, storageFor, onViewDenied }: ChatScope) {
  const key = 'chat.' + dispatchKey(origin, userId, workspace.id, sessionId);
  const storage = storageFor(key);
  const path = '/api/chat/sessions/' + sessionId + '/messages';

  function assertAllowed() {
    if (!allowsChatDelivery(origin, workspace.id) || !uuid.test(sessionId)) throw new AuthError('forbidden');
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
        const { id, fingerprint, receiptMissing } = object(value);
        if (typeof id !== 'string' || !uuid.test(id) || typeof receiptMissing !== 'boolean' ||
            (fingerprint !== undefined && (typeof fingerprint !== 'string' || !digest.test(fingerprint)))) {
          throw new AuthError('storage');
        }
        return { id, fingerprint, receiptMissing };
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

  async function submit({ content, createId, fingerprint, isCurrent, newMessage }: Submission) {
    return locked(async () => {
      const attempts = await load();
      if (attempts.some((attempt) => !attempt.fingerprint)) return 'legacyPending';
      if (attempts.length && (!newMessage || attempts.some((attempt) => !attempt.receiptMissing))) return 'pending';
      if (!content.trim() || content.length > chatMessageLimit || content.includes('\0')) throw new AuthError('request');
      for (const attempt of attempts) {
        if (attempt.fingerprint && await fingerprint(attempt.id, content) === attempt.fingerprint) return 'sameText';
      }

      const session = await readChatSession(connection, workspace, userId, sessionId).catch((cause: unknown) => {
        if (cause instanceof AuthError && (cause.kind === 'forbidden' || cause.kind === 'missing')) onViewDenied?.(cause.kind);
        throw cause;
      });
      if (!session.active) return 'rejected';
      if (!isCurrent()) return 'ready';
      const id = createId();
      if (!uuid.test(id) || attempts.some((attempt) => attempt.id === id)) throw new AuthError('storage');
      const contentFingerprint = await fingerprint(id, content);
      if (!digest.test(contentFingerprint)) throw new AuthError('storage');
      if (!isCurrent()) return 'ready';
      await save([...attempts, { id, fingerprint: contentFingerprint, receiptMissing: false }]);
      if (!isCurrent()) {
        await save(attempts);
        return 'ready';
      }
      try {
        const receipt = object(await connection.request(path, 'POST', workspace.slug, { content, submission_id: id }));
        if (typeof receipt.message_id !== 'string' || !uuid.test(receipt.message_id) ||
            typeof receipt.task_id !== 'string' || !uuid.test(receipt.task_id) ||
            receipt.supports_queue !== true || typeof receipt.queued !== 'boolean') return 'pending';
      } catch (cause) {
        const access = chatAccessDenial(cause);
        if (access === 'forbidden' || access === 'missing') onViewDenied?.(access);
        if (!access && !chatSendRejected(cause)) return 'pending';
        await save(attempts);
        return access === 'invocationDenied' ? access : 'rejected';
      }
      await save(attempts);
      return 'sent';
    });
  }

  async function reconcile(id: string, isCurrent: () => boolean) {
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
          await save(attempts.filter((entry) => entry.id !== id));
          return 'sent';
        }
        if (error?.status === 400 && error.message === 'content is required') {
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

  return { load, submit, reconcile };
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
