import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  changeQueue,
  changeWakeup,
  decodeRestoredFiles,
  pendingTurns,
  readTurnRestores,
  readWakeups,
  takeTurnRestore,
  timingFor,
} from '../src/chatTurns.ts';
import type { WorkspaceConnection } from '../src/workspaces.ts';
const session = 'chat';
function mock() {
  const data = {
    pending: {
      task_id: 'head',
      status: 'running',
      supports_queue: true,
      can_supplement: true,
      queued_tasks: [{ task_id: 'follow', message_id: 'm', status: 'queued', content: '下一条' }],
    },
    receiptHead: 'head',
    owner: 'alice',
    restored: [
      { id: 'r', task_id: 'follow', chat_session_id: session, content: '草稿', attachments: [] as object[] },
    ],
    wake: {
      id: 'w',
      chat_session_id: session,
      kind: 'at',
      title: '提醒',
      status: 'active',
      updated_at: '2027-01-01T00:00:00Z',
      fire_at: '2027-01-02T00:00:00Z',
      expires_at: '2027-01-02T00:00:00Z',
    },
  };
  const writes: string[] = [];
  const connection = {
    request: async (path, method, slug, body) => {
      assert.equal(slug, 'qa');
      if (method !== 'GET') writes.push(path);
      if (path === '/api/chat/sessions/chat')
        return {
          id: session,
          workspace_id: 'ws',
          creator_id: data.owner,
          title: '测试',
          status: 'active',
          updated_at: 'today',
          unread_count: 0,
        };
      if (path.endsWith('/pending-task')) return data.pending;
      if (path.endsWith('/prioritize')) return { task_id: 'follow', active_task_id: data.receiptHead };
      if (path.includes('/cancel?') || path.startsWith('/api/tasks/'))
        return { workspace_id: 'ws', id: path.split('/')[3], chat_session_id: session };
      if (path.endsWith('/draft-restores')) return { restores: data.restored };
      if (path.endsWith('/draft-restores/r')) {
        data.restored = [];
        return null;
      }
      if (path.endsWith('/wakeups')) return [data.wake];
      if (path.endsWith('/wakeups/w')) {
        const at = (body as { at: string }).at;
        data.wake.fire_at = at;
        return data.wake;
      }
      throw Error(path);
    },
  } as WorkspaceConnection;
  return {
    s: { workspace: { id: 'ws', slug: 'qa' }, connection, userId: 'alice', sessionId: session },
    data,
    writes,
  };
}
test('stop and queue actions depend on the reviewed queue, prioritize cannot stop a different head', async () => {
  const { s, data, writes } = mock();
  const q = await pendingTurns(s);
  data.pending.queued_tasks.push({ task_id: 'new', message_id: 'new', status: 'queued', content: '刚到' });
  await assert.rejects(
    changeQueue(s, q, 'follow', 'remove', () => true),
    /conflict/
  );
  assert.deepEqual(writes, []);
  data.pending.queued_tasks.pop();
  data.receiptHead = 'other';
  await assert.rejects(
    changeQueue(s, q, 'follow', 'now', () => true),
    /conflict/
  );
  assert.deepEqual(writes, ['/api/chat/sessions/chat/queued-tasks/follow/prioritize']);
  await changeQueue(s, q, 'follow', 'edit', () => true);
  assert.equal(
    writes.at(-1),
    '/api/tasks/follow/cancel?expected_status=queued&chat_session_id=chat&queue_action=edit'
  );
  data.owner = 'other';
  await assert.rejects(
    changeQueue(s, q, 'head', 'stop', () => true),
    /protocol/
  );
});
test('scope and local persistence verified before consuming a server-side restore', async () => {
  const { s, data, writes } = mock();
  const [r] = await readTurnRestores(s);
  await assert.rejects(
    takeTurnRestore(
      s,
      r,
      async () => {
        throw Error('disk');
      },
      () => true
    ),
    /disk/
  );
  assert.deepEqual(writes, []);
  let live = true;
  await assert.rejects(
    takeTurnRestore(
      s,
      r,
      async () => {
        live = false;
      },
      () => live
    ),
    /sessionChange/
  );
  assert.deepEqual(writes, []);
  data.restored[0].attachments = [
    {
      workspace_id: 'ws',
      chat_session_id: 'different',
      id: 'x',
      size_bytes: 1,
      filename: 'x',
      content_type: 'text/plain',
    },
  ];
  await assert.rejects(readTurnRestores(s), /protocol/);
  data.restored[0].attachments = [];
  await takeTurnRestore(
    s,
    r,
    async () => {},
    () => true
  );
  assert.equal(data.restored.length, 0);
  assert.equal(decodeRestoredFiles('{broken'), undefined);
  assert.deepEqual(decodeRestoredFiles('[]'), []);
});
test('deadline and reminder limits, scoped wakeups and a second device changing a reminder', async () => {
  const { s, data, writes } = mock();
  const [w] = await readWakeups(s);
  const now = Date.parse(w.updated);
  assert.throws(() => timingFor(w, w.updated, '', now), /request/);
  assert.deepEqual(timingFor(w, w.at, '', now), { at: '2027-01-02T00:00:00.000Z' });
  assert.throws(() => timingFor({ ...w, kind: 'check' }, w.deadline, '5', now), /request/);
  assert.deepEqual(timingFor({ ...w, kind: 'check' }, w.deadline, '30', now), {
    expires_at: '2027-01-02T00:00:00.000Z',
    interval_seconds: 1800,
  });
  data.wake.updated_at = 'new';
  await assert.rejects(
    changeWakeup(s, w, 'cancel', () => true),
    /conflict/
  );
  assert.deepEqual(writes, []);
  data.wake.chat_session_id = 'other';
  await assert.rejects(readWakeups(s), /protocol/);
});
