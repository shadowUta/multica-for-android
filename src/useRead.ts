import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AuthError } from './auth';

type ReadResult<T> = { data: T } | { error: AuthError['kind'] };
type ResolveRead<T> = (result: ReadResult<T> | undefined) => void;
type AccessError = 'forbidden' | 'missing';

export function isAccessError(kind: AuthError['kind'] | undefined): kind is AccessError {
  return kind === 'forbidden' || kind === 'missing';
}

export function isRetryableReadError(kind: AuthError['kind'] | undefined) {
  return kind === 'network' || kind === 'server' || kind === 'rateLimit';
}

export function useRead<T>(
  read: () => Promise<T>, pollMs = 20_000, invalidation = 0, verify?: () => Promise<void>, enabled = true,
  onAccessDenied?: () => void,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<AuthError['kind']>();
  const [updated, setUpdated] = useState(0);
  const [loading, setLoading] = useState(true);
  const [source, setSource] = useState(() => enabled ? read : undefined);
  const current = useRef<{ epoch: number; result?: ReadResult<T> }>({ epoch: 0 });
  const latest = useRef<{
    fetchSnapshot: (queue: boolean) => Promise<ReadResult<T> | undefined>;
    revoke: (kind: AccessError) => void;
  }>(undefined);
  const refresh = useCallback(async () => latest.current?.fetchSnapshot(true), []);
  const getCurrent = useCallback(() => current.current, []);
  const revoke = useCallback((kind: AccessError) => latest.current?.revoke(kind), []);
  const seenInvalidation = useRef(invalidation);
  useEffect(() => {
    setSource(() => enabled ? read : undefined);
    setData(undefined);
    setError(undefined);
    setUpdated(0);
    if (!enabled) {
      setLoading(false);
      return;
    }
    let live = true;
    let pending = false;
    let queued: ResolveRead<T>[] = [];
    function fail(kind: AuthError['kind']) {
      const result = { error: kind };
      current.current = { epoch: current.current.epoch + Number(isAccessError(kind)), result };
      setError(kind);
      if (!isRetryableReadError(kind)) {
        setData(undefined);
        setUpdated(0);
      }
      return result;
    }

    async function fetchSnapshot(queue: boolean): Promise<ReadResult<T> | undefined> {
      if (!live) return;
      if (pending) {
        return queue ? new Promise((resolve) => { queued.push(resolve); }) : undefined;
      }
      pending = true;
      setLoading(true);
      const epoch = current.current.epoch;
      let received = false;
      try {
        const data = await read();
        received = true;
        if (!live || current.current.epoch !== epoch) return;
        if (verify) await verify();
        if (!live || current.current.epoch !== epoch) return;
        const result = { data };
        current.current = { epoch, result };
        setData(data);
        setUpdated(Date.now());
        setError(undefined);
        return result;
      } catch (failure) {
        if (!live || current.current.epoch !== epoch) return;
        const kind = failure instanceof AuthError ? failure.kind : 'protocol';
        const result = fail(kind);
        if (isAccessError(kind)) onAccessDenied?.();
        // Invalidate the failed section before checking the parent scope.
        if (!received && verify) void verify().catch(() => {});
        return result;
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
    latest.current = { fetchSnapshot, revoke: (kind) => { if (live) fail(kind); } };
    void fetchSnapshot(false);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void fetchSnapshot(true);
    });
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void fetchSnapshot(false);
    }, pollMs);
    return () => {
      live = false;
      latest.current = undefined;
      current.current = { epoch: current.current.epoch + 1 };
      queued.forEach((resolve) => resolve(undefined));
      listener.remove();
      clearInterval(interval);
    };
  }, [read, pollMs, verify, enabled, onAccessDenied]);
  useEffect(() => {
    if (seenInvalidation.current === invalidation) return;
    seenInvalidation.current = invalidation;
    void refresh();
  }, [invalidation, refresh]);
  return enabled && source === read ? { data, error, loading, updated, refresh, getCurrent, revoke } :
    { data: undefined, error: undefined, loading: enabled, updated: 0, refresh, getCurrent, revoke };
}
