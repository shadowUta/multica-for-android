import { test } from 'node:test';
import assert from 'node:assert/strict';
import { documentDrafts } from '../src/documentDrafts.ts';

test('orders encrypted document drafts across unmounts and isolates origin/account/workspace/document', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const disk = new Map<string, string>();
  const store = (key: string) => ({ read: async () => disk.get(key) ?? null,
    write: async (value: string) => { await wait; disk.set(key, value); } });
  const args = ['https://example.test', 'u', 'w', 'd'] as const;
  const writer = documentDrafts(store, ...args);
  const draft = { base: { id: 'd', title: 'a', folder: null, content: 'b', revision: 1 }, title: 'new', content: 'draft' };
  const saving = writer.write({ kind: 'body', draft });
  await Promise.resolve();
  const latest = { kind: 'body' as const, draft: { ...draft, content: 'newest' }, merge: { ...draft, content: 'manual merge' } };
  const writing = writer.write(latest);
  const restored = documentDrafts(store, ...args).read();
  release(); await Promise.all([saving, writing]); assert.deepEqual(await restored, latest);
  for (let i = 0; i < 4; ++i) {
    const changed: [string, string, string, string] = [...args]; changed[i] += '-different';
    assert.equal(await documentDrafts(store, ...changed).read(), null);
  }
  await writer.write(null); assert.equal(await writer.read(), null);
});
