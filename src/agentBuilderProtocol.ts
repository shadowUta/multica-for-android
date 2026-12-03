import { AuthError, object } from './auth.ts';
import { pathId, rows } from './workspaces.ts';

export type BuilderDraft = {
  name: string; description: string; instructions: string; model: string;
  conversation_starters: { label: string; prompt: string }[]; skill_ids: string[];
  permission_scope: 'private' | 'workspace' | 'members'; member_ids: string[]; team_ids: string[];
  thinking_level: string; service_tier: string; avatar_url: string | null; qoder_agent_id: string;
  applied_message_id: string | null; dismissed_message_id?: string;
};
export const emptyBuilderDraft: BuilderDraft = {
  name: '', description: '', instructions: '', model: '', conversation_starters: [], skill_ids: [],
  permission_scope: 'private', member_ids: [], team_ids: [], thinking_level: '', service_tier: '',
  avatar_url: null, qoder_agent_id: '', applied_message_id: null,
};
export type BuilderRuntime = { id: string; name: string; provider: string };
export type BuilderOptions = {
  skills: { id: string; name: string; description: string }[];
  members: { id: string; name: string }[];
  models: { id: string; label: string; provider: string }[] | null;
};
const prefix = 'MULTICA_AGENT_BUILDER_INPUT\n';

function strings(value: unknown): string[] {
  if (!Array.isArray(value)) throw new AuthError('protocol');
  return [...new Set(value.map(id => pathId(id)))];
}
function starters(value: unknown) {
  return rows(value).slice(0, 3).flatMap(row => {
    if (typeof row.label !== 'string' || typeof row.prompt !== 'string' || !row.label.trim() || !row.prompt.trim()) return [];
    return [{ label: [...row.label.trim()].slice(0, 80).join(''), prompt: [...row.prompt.trim()].slice(0, 4000).join('') }];
  });
}
function permission(value: unknown): value is BuilderDraft['permission_scope'] {
  return value === 'private' || value === 'workspace' || value === 'members';
}
export function storedBuilderDraft(raw: unknown): BuilderDraft {
  if (raw == null) return { ...emptyBuilderDraft };
  const row = object(raw);
  const value = { ...emptyBuilderDraft };
  for (const key of ['name', 'description', 'instructions', 'model', 'thinking_level', 'service_tier', 'qoder_agent_id'] as const) {
    if (row[key] === undefined) continue;
    if (typeof row[key] !== 'string') throw new AuthError('protocol');
    value[key] = row[key];
  }
  if (row.permission_scope !== undefined) {
    if (!permission(row.permission_scope)) throw new AuthError('protocol');
    value.permission_scope = row.permission_scope;
  }
  if (row.avatar_url != null && typeof row.avatar_url !== 'string') throw new AuthError('protocol');
  value.avatar_url = row.avatar_url ?? null;
  value.applied_message_id = row.applied_message_id == null ? null : pathId(row.applied_message_id);
  if (row.dismissed_message_id) value.dismissed_message_id = pathId(row.dismissed_message_id);
  value.conversation_starters = starters(row.conversation_starters ?? []);
  for (const key of ['member_ids', 'team_ids', 'skill_ids'] as const) value[key] = strings(row[key] ?? []);
  return value;
}
export function builderInput(request: string, draft: BuilderDraft, runtime: BuilderRuntime, options: BuilderOptions) {
  const { name, description, instructions, model, skill_ids, member_ids, permission_scope, conversation_starters } = draft;
  return prefix + JSON.stringify({
    user_request: request.trim(), current_draft: { name, description, instructions, model, skill_ids, member_ids, permission_scope, conversation_starters },
    selected_runtime: runtime, available_runtime_models: options.models, available_workspace_skills: options.skills,
    available_workspace_members: options.members,
  });
}
export function builderMessageText(role: string, content: string) {
  if (role === 'assistant') return content.replace(/\s*<agent_draft>[\s\S]*?<\/agent_draft>/g, '').split('<agent_draft>')[0].trim();
  if (!content.startsWith(prefix)) return content;
  try {
    const request = object(JSON.parse(content.slice(prefix.length))).user_request;
    return typeof request === 'string' ? request : '';
  } catch { return ''; }
}
export function builderProposal(content: string, completed: boolean): Record<string, unknown> | undefined {
  const match = /<agent_draft>([\s\S]*?)(<\/agent_draft>|$)/.exec(content);
  if (!match || (!match[2] && !completed)) return;
  try { return object(JSON.parse(match[1])); } catch {
    // Some CLI agents emit actual line breaks inside a quoted instruction.
    const repaired = match[1].replace(/"(?:[^"\\]|\\[\s\S])*"/g,
      quoted => quoted.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'));
    try { return object(JSON.parse(repaired)); } catch { return; }
  }
}
export function applyBuilderProposal(draft: BuilderDraft, row: Record<string, unknown>, id: string, options: BuilderOptions): BuilderDraft {
  const result = { ...draft, applied_message_id: id };
  for (const key of ['name', 'description', 'instructions'] as const) if (typeof row[key] === 'string') result[key] = row[key];
  if (typeof row.model === 'string' && row.model !== draft.model && options.models?.length &&
      (!row.model || options.models.some(item => item.id === row.model))) {
    result.model = row.model;
    result.thinking_level = ''; result.service_tier = '';
  }
  if (permission(row.permission_scope)) result.permission_scope = row.permission_scope;
  if (Array.isArray(row.conversation_starters)) {
    result.conversation_starters = starters(row.conversation_starters.filter(item => !!item && typeof item === 'object'));
  }
  for (const [key, directory] of [['skill_ids', options.skills], ['member_ids', options.members]] as const) {
    if (Array.isArray(row[key])) result[key] = [...new Set(row[key].filter((choice): choice is string =>
      typeof choice === 'string' && directory.some(item => item.id === choice)))];
  }
  if (result.permission_scope !== 'members') {
    result.member_ids = [];
    result.team_ids = [];
  }
  return result;
}
