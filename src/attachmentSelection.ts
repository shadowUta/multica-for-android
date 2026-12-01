import { AuthError, type AttachmentUploadTransport, type PickedAttachment } from './auth';

export async function pickAttachment(_signal?: AbortSignal): Promise<PickedAttachment | null> {
  throw new AuthError('request');
}

export function discardAttachment(_file: PickedAttachment): void {}

export const attachmentUploadTransport: AttachmentUploadTransport | undefined = undefined;
