import { requireNativeModule } from 'expo';
import { AuthError, type AttachmentUploadTransport, type PickedAttachment } from './auth';

type DocumentModule = {
  beginPick(): string;
  pick(id: string): Promise<PickedAttachment | null>;
  pickMany(id: string): Promise<PickedAttachment[]>;
  cancelPick(id: string): void;
  discard(id: string): void;
  chooseDestination(name: string, mime: string): Promise<string | null>;
  beginUpload(url: string, headers: Record<string, string>, fileId: string, target: Record<string, string>): string;
  uploadResult(id: string): Promise<{ status: number; text: string }>;
  cancelUpload(id: string): void;
};

function documents() {
  return requireNativeModule<DocumentModule>('MulticaAttachmentDocuments');
}

async function selectDocuments(multiple: boolean, signal?: AbortSignal): Promise<PickedAttachment[]> {
  if (signal?.aborted) throw new AuthError('sessionChange');
  const native = documents();
  const id = native.beginPick();
  const cancel = () => native.cancelPick(id);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const files = multiple ? await native.pickMany(id) : [await native.pick(id)].filter((file): file is PickedAttachment => file !== null);
    if (signal?.aborted) {
      for (const file of files) native.discard(file.id);
      throw new AuthError('sessionChange');
    }
    return files;
  } catch (error) {
    if (signal?.aborted) throw new AuthError('sessionChange');
    if ((error as { code?: string })?.code === 'ERR_ATTACHMENT_PICK_LIMIT') throw new AuthError('request');
    throw new AuthError('storage');
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
  }
}

export async function pickAttachment(signal?: AbortSignal) {
  return (await selectDocuments(false, signal))[0] ?? null;
}

export function pickAttachments(signal?: AbortSignal) {
  return selectDocuments(true, signal);
}

export function discardAttachment(file: PickedAttachment) {
  documents().discard(file.id);
}

export function chooseAttachmentDestination(name: string, mime: string) {
  return documents().chooseDestination(name, mime);
}

export const attachmentUploadTransport: AttachmentUploadTransport = async (url, { headers, signal, file, target }) => {
  if (signal.aborted) throw new AuthError('sessionChange');
  const native = documents();
  const fields: Record<string, string> = 'issueId' in target ? { issue_id: target.issueId } :
    'chatSessionId' in target ? { chat_session_id: target.chatSessionId } :
    'skillConflict' in target ? { on_conflict: target.skillConflict } :
    'pluginWorkspaceId' in target ? {plugin_workspace_id:target.pluginWorkspaceId} : {};
  const id = native.beginUpload(url, headers, file.id, fields);
  const cancel = () => native.cancelUpload(id);
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const { status, text } = await native.uploadResult(id);
    if (signal.aborted) throw new AuthError('sessionChange');
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      if (status === 200 || status === 201) throw new AuthError('protocol');
    }
    return { status, body };
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError(signal.aborted ? 'sessionChange' : 'network');
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
};
