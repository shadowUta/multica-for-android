import { useEffect, useMemo, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { AuthError, object } from './auth';
import { dispatchKey } from './dispatch';
import type { SessionStorage } from './session';

type Context = { origin: string; userId: string; workspace: { id: string };
  storageFor: (key: string) => SessionStorage };
type Entry<T> = { version: string; fields: T };
const writing = new Map<string, Promise<void>>();
const cleared = new Map<string, Set<(version: string) => void>>();

function serialize(key: string, operation: () => Promise<void>) {
  const result = (writing.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  writing.set(key, result);
  return result.finally(() => { if (writing.get(key) === result) writing.delete(key); });
}

export function useWorkspaceForm<T extends Record<string, string>>(context: Context, form: string, defaults: T, addedFields?: readonly (keyof T & string)[]) {
  const key = 'form.' + dispatchKey(context.origin, context.userId, context.workspace.id, form);
  const store = useMemo(() => context.storageFor(key), [context.storageFor, key]);
  const [entry, setEntry] = useState<Entry<T>>();
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  const active = useRef(false);
  const current = useRef<Entry<T>>(undefined);
  const fields = useRef(defaults);
  fields.current = defaults;
  useEffect(() => {
    let live = true;
    active.current = true;
    setReady(false); setError(''); current.current = undefined; setEntry(undefined);
    const onCleared = (version: string) => {
      if (current.current?.version === version) { current.current = undefined; setEntry(undefined); setError(''); }
    };
    const listeners = cleared.get(key) ?? new Set();
    listeners.add(onCleared); cleared.set(key, listeners);
    async function read() {
      const raw = await store.read();
      const saved: unknown = raw && JSON.parse(raw);
      if (!live) return;
      if (saved != null) {
        const data = object(saved), values = object(data.fields);
        for (const name of addedFields ?? []) {
          if (!Object.hasOwn(values, name)) values[name] = fields.current[name];
        }
        if (data.key !== key || typeof data.version !== 'string' ||
            Object.keys(fields.current).some(name => typeof values[name] !== 'string')) throw new AuthError('storage');
        const value = { version: data.version, fields: values as T };
        current.current = value; setEntry(value);
      }
      setReady(true);
    }
    void serialize(key,read).catch(() => { if (live) setError('本机草稿读取失败。'); });
    return () => {
      live = false; active.current = false; listeners.delete(onCleared);
      if (!listeners.size) cleared.delete(key);
    };
  }, [key, store, attempt, addedFields]);

  function persist(value: Entry<T>) {
    return serialize(key, async () => {
      if (current.current === value) await store.write(JSON.stringify({ key, ...value }));
    }).then(() => {
      if (active.current && current.current === value) setError('');
    }, () => {
      if (active.current && current.current === value) setError('本机草稿保存失败，请重新保存。');
      throw new AuthError('storage');
    });
  }
  function change(patch: Partial<T>) {
    if (!ready) return;
    const next = { version: randomUUID(), fields: { ...(current.current?.fields ?? fields.current), ...patch } as T };
    current.current = next; setEntry(next);
    void persist(next).catch(() => {});
  }
  async function flush() {
    if (!ready) throw new AuthError('storage');
    const value = current.current;
    if (value) await persist(value);
    return value;
  }
  async function clearVersion(version: string) {
    await serialize(key, async () => {
      const raw = await store.read();
      if (raw && object(JSON.parse(raw) ?? {}).version === version) await store.write('null');
      cleared.get(key)?.forEach(listener => listener(version));
    });
  }
  const clear = async (value: Entry<T> | undefined) => { if (value) await clearVersion(value.version); };
  return { value: entry?.fields ?? defaults, entry, ready, error, change, flush, clear, clearVersion, retry: () => {
    if (ready && current.current) void persist(current.current).catch(() => {});
    else retry(n => n + 1);
  } };
}
