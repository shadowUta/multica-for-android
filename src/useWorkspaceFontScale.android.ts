import { requireNativeModule } from 'expo';
import { useSyncExternalStore } from 'react';

type WorkspaceFontScaleModule = {
  getFontScale(): number | null;
  fontSizeInDp(size: number): number | null;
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

export function createWorkspaceFontSizeResolver() {
  const sizes = new Map<number, number>();
  return (sp: number) => {
    const cached = sizes.get(sp);
    if (cached !== undefined) return cached;
    const dp = fontScale.fontSizeInDp(sp);
    if (dp !== null) sizes.set(sp, dp);
    return dp;
  };
}
