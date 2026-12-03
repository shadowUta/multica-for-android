import { AuthError, object, type PickedAttachment } from './auth.ts';
import { readChatSession } from './personal.ts';
import type { PersonalScope } from './inboxActions.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export type TurnScope = PersonalScope & { sessionId: string };
const base = (s: TurnScope) => '/api/chat/sessions/' + pathId(s.sessionId);
const bad = (kind: 'protocol' | 'conflict' | 'missing' | 'request' | 'sessionChange'): never => {
  throw new AuthError(kind);
};
const route = (s: TurnScope, path: string) => s.connection.request(base(s) + path, 'GET', s.workspace.slug);
const current = (live: () => boolean) => {
  if (!live()) bad('sessionChange');
};
async function access(s: TurnScope, write = false) {
  const session = await readChatSession(s.connection, s.workspace, s.userId, s.sessionId);
  if (write && !session.active) bad('conflict');
}
export async function pendingTurns(s: TurnScope) {
  await access(s);
  const row = object(await route(s, '/pending-task'));
  const items = rows(row.queued_tasks ?? []).map((item) => {
    if (item.status !== 'queued') return bad('protocol');
    return {
      id: pathId(item.task_id),
      messageId: pathId(item.message_id),
      text: textField(item.content),
      wakeup: textField(item.wakeup_id),
    };
  });
  const head = row.task_id ? pathId(row.task_id) : '';
  if (
    (items.length && (!head || !row.supports_queue)) ||
    new Set([head, ...items.map((v) => v.id)]).size !== items.length + 1
  )
    bad('protocol');
  return {
    head,
    status: textField(row.status),
    reason: textField(row.wait_reason),
    items,
    queue: row.supports_queue === true,
    steer: row.can_supplement === true && row.status === 'running' && !!head,
  };
}
export type Queue = Awaited<ReturnType<typeof pendingTurns>>;
export type QueueChange = 'clear' | 'stop' | 'edit' | 'remove' | 'now';
const queueIds = (q: Queue) => JSON.stringify([q.head, ...q.items.map((v) => v.id)]);
export async function changeQueue(
  s: TurnScope,
  seen: Queue,
  id: string,
  action: QueueChange,
  live: () => boolean
) {
  await access(s, true);
  const q = await pendingTurns(s);
  if (!q.head || q.head !== seen.head || queueIds(q) !== queueIds(seen)) bad('conflict');
  current(live);
  if (action === 'clear') {
    if (!q.queue || !q.items.length) bad('conflict');
    await s.connection.request(base(s) + '/queued-tasks', 'DELETE', s.workspace.slug);
  } else {
    if (action === 'stop' ? id !== q.head : !q.queue || !q.items.some((t) => t.id === id)) bad('conflict');
    let cancel = id;
    if (action === 'now') {
      if (!['running', 'dispatched', 'waiting_local_directory'].includes(q.status)) bad('conflict');
      const result = object(
        await s.connection.request(
          base(s) + '/queued-tasks/' + pathId(id) + '/prioritize',
          'POST',
          s.workspace.slug
        )
      );
      if (result.task_id !== id || result.active_task_id !== q.head) bad('conflict');
      current(live);
      cancel = q.head;
    }
    const guarded =
      action === 'edit' || action === 'remove'
        ? action
        : action === 'stop' && q.status === 'queued'
          ? 'edit'
          : null;
    const guard = guarded
      ? '?expected_status=queued&chat_session_id=' + pathId(s.sessionId) + '&queue_action=' + guarded
      : '';
    const result = object(
      await s.connection.request('/api/tasks/' + pathId(cancel) + '/cancel' + guard, 'POST', s.workspace.slug)
    );
    assertWorkspace(result, s.workspace);
    if (result.id !== cancel || (result.chat_session_id && result.chat_session_id !== s.sessionId))
      bad('protocol');
  }
  current(live);
  return pendingTurns(s);
}
export async function readTurnRestores(s: TurnScope) {
  await access(s);
  return rows(object(await route(s, '/draft-restores')).restores).map((row) => {
    if (row.chat_session_id !== s.sessionId || typeof row.content !== 'string') return bad('protocol');
    return {
      id: pathId(row.id),
      task: pathId(row.task_id),
      content: row.content,
      files: rows(row.attachments ?? []).map((f) => {
        assertWorkspace(f, s.workspace);
        if (
          f.chat_session_id !== s.sessionId ||
          f.issue_id ||
          f.comment_id ||
          f.chat_message_id ||
          !Number.isSafeInteger(f.size_bytes) ||
          Number(f.size_bytes) < 0
        )
          return bad('protocol');
        return {
          id: pathId(f.id),
          name: requiredString(f.filename),
          mime: requiredString(f.content_type),
          size: Number(f.size_bytes),
        } satisfies PickedAttachment;
      }),
    };
  });
}
export type RestoredTurn = Awaited<ReturnType<typeof readTurnRestores>>[number];
export function decodeRestoredFiles(raw: string): PickedAttachment[] | undefined {
  try {
    const files = rows(JSON.parse(raw)).map((f) => {
      if (!Number.isSafeInteger(f.size) || Number(f.size) < 0) throw new Error();
      return {
        id: pathId(f.id),
        name: requiredString(f.name),
        mime: requiredString(f.mime),
        size: Number(f.size),
      };
    });
    return files.length <= 16 && new Set(files.map((f) => f.id)).size === files.length ? files : undefined;
  } catch {
    return undefined;
  }
}
export async function takeTurnRestore(
  s: TurnScope,
  seen: RestoredTurn,
  store: (item: RestoredTurn) => Promise<void>,
  live: () => boolean
) {
  const match = (await readTurnRestores(s)).find((v) => v.id === seen.id);
  if (!match || JSON.stringify(match) !== JSON.stringify(seen)) return bad('conflict');
  current(live);
  await store(match);
  current(live);
  await s.connection.request(base(s) + '/draft-restores/' + pathId(match.id), 'DELETE', s.workspace.slug);
}
function wake(s: TurnScope, row: Record<string, unknown>) {
  if (row.chat_session_id !== s.sessionId || !['at', 'check', 'condition'].includes(String(row.kind)))
    return bad('protocol');
  return {
    id: pathId(row.id),
    kind: requiredString(row.kind),
    title: requiredString(row.title),
    instruction: textField(row.instruction),
    status: requiredString(row.status),
    updated: requiredString(row.updated_at),
    at: textField(row.fire_at),
    deadline: textField(row.expires_at),
    interval: typeof row.interval_seconds === 'number' ? row.interval_seconds : 0,
    next: textField(row.next_eval_at),
    note: textField(row.last_check_note),
    lastTask: textField(row.last_task_id),
    lastStatus: textField(row.last_task_status),
    error: textField(row.last_error),
  };
}
export async function readWakeups(s: TurnScope) {
  await access(s);
  return rows(await route(s, '/wakeups')).map((row) => wake(s, row));
}
export type Wakeup = Awaited<ReturnType<typeof readWakeups>>[number];
export const retryWake = (w: Wakeup) =>
  ['fired', 'expired'].includes(w.status) && !!w.lastTask && ['failed', 'cancelled'].includes(w.lastStatus);
export type Timing = { at?: string; expires_at?: string; interval_seconds?: number };
export function timingFor(w: Wakeup, time: string, minutes: string, now = Date.now()): Timing {
  if (w.status !== 'active') return bad('conflict');
  const parsed = Date.parse(time);
  if (!Number.isFinite(parsed) || parsed <= now || parsed - now > (w.kind === 'at' ? 30 : 7) * 86400000)
    return bad('request');
  const iso = new Date(Math.floor(parsed / 1000) * 1000).toISOString();
  if (w.kind === 'at') return { at: iso };
  if (w.kind === 'condition') return { expires_at: iso };
  const seconds = Number(minutes) * 60;
  if (!Number.isSafeInteger(seconds) || seconds < 600 || Math.floor((parsed - now) / (seconds * 1000)) > 100)
    return bad('request');
  return { expires_at: iso, interval_seconds: seconds };
}
export async function changeWakeup(
  s: TurnScope,
  seen: Wakeup,
  action: 'cancel' | 'retry' | 'reschedule',
  live: () => boolean,
  timing?: Timing
) {
  await access(s, true);
  const w = (await readWakeups(s)).find((v) => v.id === seen.id);
  if (
    !w ||
    JSON.stringify(w) !== JSON.stringify(seen) ||
    (action === 'retry' ? !retryWake(w) : w.status !== 'active')
  )
    return bad('conflict');
  if (action === 'reschedule' && !timing) return bad('request');
  current(live);
  const response = object(
    await s.connection.request(
      base(s) + '/wakeups/' + pathId(w.id) + (action === 'reschedule' ? '' : '/' + action),
      action === 'reschedule' ? 'PATCH' : 'POST',
      s.workspace.slug,
      timing
    )
  );
  const changed = wake(s, response);
  if (
    changed.id !== w.id ||
    (action === 'cancel' && changed.status !== 'cancelled') ||
    (action === 'reschedule' &&
      ((timing?.at && Date.parse(changed.at) !== Date.parse(timing.at)) ||
        (timing?.expires_at && Date.parse(changed.deadline) !== Date.parse(timing.expires_at)) ||
        (timing?.interval_seconds && changed.interval !== timing.interval_seconds)))
  )
    return bad('protocol');
  current(live);
  return readWakeups(s);
}
