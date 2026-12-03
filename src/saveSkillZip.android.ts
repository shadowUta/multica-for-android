import { requireNativeModule } from 'expo';
import { AuthError } from './auth';
import type { SkillArchive } from './teamSkills';

type SkillDocuments = {
  chooseSkillDestination(name: string): Promise<string|null>;
  saveSkillZip(id: string, files: Record<string,string>): Promise<void>;
  cancelSkillExport(id: string): void;
};
export async function saveSkillZip(archive: SkillArchive, verify: () => Promise<void>, signal: AbortSignal) {
  if (signal.aborted) throw new AuthError('sessionChange');
  const native = requireNativeModule<SkillDocuments>('MulticaAttachmentDocuments');
  const id = await native.chooseSkillDestination(archive.name.replace(/[/\\:\u0000-\u001f]/gu,'_') + '.zip');
  if (!id) return false;
  const cancel = () => native.cancelSkillExport(id);
  signal.addEventListener('abort',cancel,{once:true});
  try {
    if (signal.aborted) throw new AuthError('sessionChange');
    await verify();
    if (signal.aborted) throw new AuthError('sessionChange');
    await native.saveSkillZip(id,archive.files);
    return true;
  } finally {
    signal.removeEventListener('abort',cancel);
    cancel();
  }
}
