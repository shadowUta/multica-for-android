import { requireNativeModule } from 'expo';

export function openAttachment(name: string, mime: string, bytes: Uint8Array) {
  return requireNativeModule<{ open(name: string, mime: string, bytes: Uint8Array): void }>('MulticaAttachmentViewer')
    .open(name, mime, bytes);
}
