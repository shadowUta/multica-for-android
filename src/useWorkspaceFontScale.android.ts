import { requireNativeModule } from 'expo';
import { useSyncExternalStore } from 'react';

type WorkspaceFontScaleModule = {
  getFontScale(): number | null;
  addListener(event: 'onFontScaleChanged', listener: () => void): { remove(): void };
};

const fontScale = requireNativeModule<WorkspaceFontScaleModule>('MulticaWorkspaceFontScale');

function subscribe(onChange: () => void) {
  const listener = fontScale.addListener('onFontScaleChanged', onChange);
  return () => listener.remove();
}

export function useWorkspaceFontScale(windowFontScale: number): number {
  return useSyncExternalStore(subscribe, () => fontScale.getFontScale() ?? windowFontScale);
}
