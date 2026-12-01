const labOrigin = 'https://127.0.0.1:19893';
const labWorkspace = '93000000-0000-4000-8000-000000000001';
export const attachmentLabSession = '93000000-0000-4000-8000-000000000004';
export type AttachmentTarget = { kind: 'issue' | 'chat'; id: string };

export function allowsAttachmentLabChat(origin: string, workspaceId: string) {
  return process.env.EXPO_PUBLIC_LOCAL_ATTACHMENTS === '1' && origin === labOrigin && workspaceId === labWorkspace;
}

export function allowsAttachmentUpload(origin: string, workspaceId: string, target: AttachmentTarget) {
  if (!allowsAttachmentLabChat(origin, workspaceId)) return false;
  return target.kind === 'issue' ? target.id === '93000000-0000-4000-8000-000000000002' :
    target.kind === 'chat' && target.id === attachmentLabSession;
}
