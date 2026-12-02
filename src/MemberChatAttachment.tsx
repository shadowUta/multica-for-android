import { AttachmentActions } from './AttachmentActions';
import { verifyRoomFile, type MemberChatScope, type MemberFile } from './memberChat';

export function MemberChatAttachment({
  scope,
  roomId,
  messageId,
  file,
  fontScale,
  onAccessLost,
  disabled,
}: {
  scope: MemberChatScope;
  roomId: string;
  messageId: string;
  file: MemberFile;
  fontScale?: number;
  onAccessLost?: () => void;
  disabled?: boolean;
}) {
  return (
    <AttachmentActions
      key={JSON.stringify([scope.userId, scope.workspace.id, roomId, messageId, file.id])}
      file={file}
      memberRoomId={roomId}
      connection={scope.connection}
      workspace={scope.workspace}
      fontScale={fontScale}
      disabled={
        disabled ||
        !roomId ||
        file.roomId !== roomId ||
        file.workspaceId !== scope.workspace.id ||
        file.messageId !== messageId
      }
      onAccessLost={onAccessLost}
      verify={() => verifyRoomFile(scope, roomId, messageId, file)}
    />
  );
}
