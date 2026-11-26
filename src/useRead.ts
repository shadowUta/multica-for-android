import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AuthError } from './auth';

type ReadResult<T> = { data: T } | { error: AuthError['kind'] };
type ResolveRead<T> = (result: ReadResult<T> | undefined) => void;

export function useRead<T>(
  read: () => Promise<T>, pollMs = 20_000, invalidation = 0, verify?: () => Promise<void>,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<AuthError['kind']>();
  const [updated, setUpdated] = useState(0);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState(() => read);
  const latest = useRef<(queue: boolean) => Promise<ReadResult<T> | undefined>>(async () => undefined);
  const refresh = useCallback(() => latest.current(true), []);
  const seenInvalidation = useRef(invalidation);
  useEffect(() => {
    let live = true;
    let pending = false;
    let queued: ResolveRead<T>[] = [];
    async function fetchSnapshot(queue: boolean): Promise<ReadResult<T> | undefined> {
      if (!live) return;
      if (pending) {
        return queue ? new Promise((resolve) => { queued.push(resolve); }) : undefined;
      }
      pending = true;
      setLoading(true);
      try {
        let result: T;
        try {
          result = await read();
        } finally {
          if (live && verify) await verify();
        }
        if (!live) return;
        setData(result);
        setUpdated(Date.now());
        setError(undefined);
        return { data: result };
      } catch (failure) {
        if (!live) return;
        const kind = failure instanceof AuthError ? failure.kind : 'protocol';
        setError(kind);
        if (kind !== 'network' && kind !== 'server' && kind !== 'rateLimit') {
          setData(undefined);
          setUpdated(0);
        }
        return { error: kind };
      } finally {
        pending = false;
        if (live && queued.length) {
          const waiting = queued;
          queued = [];
          void fetchSnapshot(false).then((result) => { waiting.forEach((resolve) => resolve(result)); });
        } else if (live) {
          setLoading(false);
        }
      }
    }
    latest.current = fetchSnapshot;
    setSource(() => read);
    setData(undefined);
    setError(undefined);
    setUpdated(0);
    void fetchSnapshot(false);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void fetchSnapshot(true);
    });
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void fetchSnapshot(false);
    }, pollMs);
    return () => {
      live = false;
      queued.forEach((resolve) => resolve(undefined));
      listener.remove();
      clearInterval(interval);
    };
  }, [read, pollMs, verify]);
  useEffect(() => {
    if (seenInvalidation.current === invalidation) return;
    seenInvalidation.current = invalidation;
    void refresh();
  }, [invalidation, refresh]);
  return source === read ? { data, error, loading, updated, refresh } :
    { data: undefined, error: undefined, loading: true, updated: 0, refresh };
}
