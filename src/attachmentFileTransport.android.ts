import { requireNativeModule } from 'expo';
import { AttachmentSpaceError, AuthError, type AttachmentFileTransport } from './auth';

type NativeAttachmentViewer = {
  begin(url: string, headers: Record<string, string>): string;
  response(id: string): Promise<{ status: number; location?: string }>;
  save(id: string, name: string, size: number): Promise<boolean>;
  close(id: string): void;
  discard(id: string): void;
  open(id: string, mime: string): void;
  clearViewed(): Promise<void>;
};

export function clearViewedAttachmentCache() {
  return requireNativeModule<NativeAttachmentViewer>('MulticaAttachmentViewer').clearViewed();
}

export const attachmentFileTransport: AttachmentFileTransport = async (url, { headers, signal }) => {
  const native = requireNativeModule<NativeAttachmentViewer>('MulticaAttachmentViewer');
  if (signal.aborted) throw new AuthError('network');
  const id = native.begin(url, headers);
  const close = () => {
    signal.removeEventListener('abort', close);
    native.close(id);
  };
  signal.addEventListener('abort', close, { once: true });
  try {
    const { status, location } = await native.response(id);
    return {
      status,
      headers: { get: (header: string) => header === 'location' ? location ?? null : null },
      close,
      async save(name, size) {
        try {
          if (!await native.save(id, name, size)) throw new AuthError('protocol');
          if (signal.aborted) throw new AuthError('network');
          return { open: (mime) => native.open(id, mime), discard: () => native.discard(id) };
        } catch (error) {
          native.discard(id);
          if (error instanceof AuthError) throw error;
          const code = (error as { code?: string } | undefined)?.code;
          if (code === 'ERR_ATTACHMENT_DISK_SPACE_CAN_CLEAR') throw new AttachmentSpaceError('disk', true);
          if (code === 'ERR_ATTACHMENT_DISK_SPACE') throw new AttachmentSpaceError('disk');
          if (code === 'ERR_ATTACHMENT_CACHE_FULL') throw new AttachmentSpaceError('cache');
          throw new AuthError('network');
        }
      },
    };
  } catch {
    close();
    throw new AuthError('network');
  }
};
