import type { AttachmentFileTransport } from './auth';

export const attachmentFileTransport: AttachmentFileTransport | undefined = undefined;

export async function clearViewedAttachmentCache(): Promise<void> {
  throw new Error('Attachment viewer is unavailable on this platform');
}
