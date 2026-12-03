import { AuthError } from './auth';
import type { SkillArchive } from './teamSkills';

export async function saveSkillZip(_archive: SkillArchive, _verify: () => Promise<void>, _signal: AbortSignal): Promise<boolean> {
  throw new AuthError('storage');
}
