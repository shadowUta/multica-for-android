import { AuthError, object } from './auth.ts';
import { textField, type WorkspaceConnection } from './workspaces.ts';

export const languages = {en:'English','zh-Hans':'简体中文','zh-Hant':'繁體中文',ko:'한국어',ja:'日本語',fr:'Français',
  es:'Español',ru:'Русский','pt-BR':'Português (Brasil)'} as const;
export type ProfileFields = {name:string; profile_description:string; avatar_url:string; language:string; timezone:string};
const keys: (keyof ProfileFields)[] = ['name','profile_description','avatar_url','language','timezone'];

function readProfile(raw: unknown, id: string): ProfileFields {
  const row = object(raw);
  if (row.id !== id || typeof row.name !== 'string') throw new AuthError('protocol');
  return {name:row.name,profile_description:textField(row.profile_description),avatar_url:textField(row.avatar_url),
    language:textField(row.language),timezone:textField(row.timezone)};
}
export async function getProfile(connection: WorkspaceConnection, id: string) {
  return readProfile(await connection.request('/api/me','GET'), id);
}
export function profileProblem(fields: ProfileFields, previous: ProfileFields) {
  if (!fields.name.trim()) return '请输入显示名称。';
  if ([...fields.profile_description.trim()].length > 2000) return '个人介绍最多 2,000 字。';
  if (fields.language !== previous.language && !Object.hasOwn(languages, fields.language)) return '请选择服务支持的语言。';
  if (fields.timezone && fields.timezone !== previous.timezone) {
    try { new Intl.DateTimeFormat('en', {timeZone:fields.timezone}); } catch {return '请选择有效的时区。';}
  }
  if (fields.avatar_url && fields.avatar_url !== previous.avatar_url && !/^emoji:\S+$/u.test(fields.avatar_url)) {
    try {
      const url = new URL(fields.avatar_url);
      if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return '头像图片需使用 HTTPS 地址。';
    } catch { return '头像图片需使用 HTTPS 地址。'; }
  }
}
export async function updateProfile(connection: WorkspaceConnection, id: string, previous: ProfileFields, next: ProfileFields) {
  if (profileProblem(next,previous)) throw new AuthError('request');
  const changed = keys.filter(key => next[key].trim() !== previous[key]);
  if (!changed.length) return previous;
  const live = await getProfile(connection,id);
  if (changed.some(key => live[key] !== previous[key] && live[key] !== next[key].trim())) throw new AuthError('conflict');
  const patch = Object.fromEntries(changed.map(key => [key,next[key].trim()]));
  const saved = readProfile(await connection.request('/api/me','PATCH',undefined,patch),id);
  if (changed.some(key => saved[key] !== patch[key] && !(key === 'avatar_url' && saved.avatar_url && patch.avatar_url?.startsWith('https://')))) {
    throw new AuthError('protocol');
  }
  return saved;
}
