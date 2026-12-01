import { requireOptionalNativeModule } from 'expo';
import type { WorkspaceNoticeNative } from './workspaceNoticeNative';

export function getWorkspaceNoticeNative(): WorkspaceNoticeNative | null {
  return requireOptionalNativeModule<WorkspaceNoticeNative>('MulticaWorkspaceNotices');
}
