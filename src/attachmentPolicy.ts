export type AttachmentTarget = { kind: 'issue' | 'chat'; id: string };

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function allowsAttachmentUpload(workspaceId: string, target: AttachmentTarget) {
  return uuid.test(workspaceId) && uuid.test(target.id) && (target.kind === 'issue' || target.kind === 'chat');
}
