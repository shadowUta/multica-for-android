import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useRead } from './useRead';

export function useMemberChatRead<T>(read: () => Promise<T>, pollMs: number, invalidation: number) {
  const generation = useRef(0);
  const [visibility, setVisibility] = useState(() => ({
    active: AppState.currentState === 'active',
    generation: 0,
  }));
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      generation.current += 1;
      setVisibility({ active: state === 'active', generation: generation.current });
    });
    return () => listener.remove();
  }, []);
  const checkedRead = useCallback(async () => {
    const started = generation.current;
    return { value: await read(), generation: started };
  }, [read]);
  const snapshot = useRead(checkedRead, pollMs, invalidation);
  // Keep native document-picking and Save As operations mounted while the activity is hidden.
  // Only a successful read started in this foreground visit can reveal the content.
  const retained = snapshot.error ? undefined : snapshot.data?.value;
  const data = visibility.active && snapshot.data?.generation === visibility.generation ? retained : undefined;
  return { ...snapshot, data, retained, updated: data === undefined ? 0 : snapshot.updated };
}
