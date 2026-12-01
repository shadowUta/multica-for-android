export type WorkspaceNoticeNative = {
  enabled(key: string): boolean;
  bind(key: string, origin: string, workspace: string, slug: string, user: string, frame: string, version: string, enable: boolean): boolean;
  disable(key: string): void; release(key: string): void; consumeOpen(key: string): boolean;
  addListener(event: 'onInboxOpen', callback: () => void): { remove(): void };
};

export function getWorkspaceNoticeNative(): WorkspaceNoticeNative | null { return null; }
