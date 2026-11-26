export function useWorkspaceFontScale(windowFontScale: number): number {
  return windowFontScale;
}

export function createWorkspaceFontSizeResolver(): ((sp: number) => number | null) | undefined {
  return undefined;
}
