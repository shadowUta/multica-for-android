import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AuthError } from './auth';

export function useRead<T>(read: () => Promise<T>, pollMs = 20_000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<AuthError['kind']>();
  const [updated, setUpdated] = useState(0);
  const [loading, setLoading] = useState(true);
  const active = useRef(false);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (!active.current || pending.current) return;
    pending.current = true;
    setLoading(true);
    try {
      const result = await read();
      if (!active.current) return;
      setData(result);
      setUpdated(Date.now());
      setError(undefined);
    } catch (failure) {
      if (!active.current) return;
      const kind = failure instanceof AuthError ? failure.kind : 'protocol';
      setError(kind);
      if (kind !== 'network' && kind !== 'server' && kind !== 'rateLimit') {
        setData(undefined);
        setUpdated(0);
      }
    } finally {
      pending.current = false;
      if (active.current) setLoading(false);
    }
  }, [read]);
  useEffect(() => {
    active.current = true;
    void refresh();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    const interval = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, pollMs);
    return () => {
      active.current = false;
      listener.remove();
      clearInterval(interval);
    };
  }, [refresh, pollMs]);
  return { data, error, loading, updated, refresh };
}
