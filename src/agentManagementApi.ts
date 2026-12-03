import { AuthError, object, type Method } from './auth.ts';
import { catalog, detail, isAdmin, manages, memberRole, members, squadRoster, type AdminScope } from './administrationApi.ts';
import { type AgentInvocationTarget, type AgentSettingsScope } from './agentSettings.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

export type ManagerScope = AgentSettingsScope;
type Live = () => boolean;
export const agentRoute = (id: string) => '/api/agents/' + pathId(id);
export function managementRequest(s: ManagerScope, route: string, method: Method = 'GET', body?: object) {
  return s.connection.request(route, method, s.workspace.slug, body);
}
export const directoryScope = (s: ManagerScope): AdminScope => ({ ...s, workspace: { name: s.workspace.slug, ...s.workspace } });
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function current(live: Live) { if (!live()) throw new AuthError('sessionChange'); }
function scoped(s: ManagerScope, raw: unknown) {
  const row = object(raw);
  assertWorkspace(row, s.workspace);
  return row;
}
async function context(s: ManagerScope) {
  const directory = await members(directoryScope(s));
  const role = memberRole(directory, s.userId);
  if (role === 'guest') throw new AuthError('forbidden');
  return { directory, role };
}
export async function agentManagement(s: ManagerScope, id: string) {
  const { directory, role } = await context(s);
  const [entry,runtimes] = await Promise.all([managementRequest(s,agentRoute(id)),managementRequest(s,'/api/runtimes')]);
  const row = scoped(s, entry);
  if (row.id !== id) throw new AuthError('protocol');
  const owner = textField(row.owner_id), archived = row.archived_at != null;
  const manager = owner === s.userId || isAdmin(role);
  const mode = row.permission_mode;
  if (mode !== 'private' && mode !== 'public_to') throw new AuthError('protocol');
  const targets = rows(row.invocation_targets ?? []).map((t): AgentInvocationTarget => {
    if (t.target_type !== 'workspace' && t.target_type !== 'member' && t.target_type !== 'team') throw new AuthError('protocol');
    const target = t.target_type === 'workspace' && t.target_id == null ? s.workspace.id : pathId(t.target_id);
    if (t.target_type === 'workspace' && target !== s.workspace.id) throw new AuthError('protocol');
    return { type: t.target_type, id: target };
  }).sort((a,b) => (a.type+a.id).localeCompare(b.type+b.id));
  const args: unknown = row.custom_args ?? [];
  if (!Array.isArray(args) || args.some(a => typeof a !== 'string')) throw new AuthError('protocol');
  const starters = rows(row.conversation_starters ?? []).map(x => ({ label: requiredString(x.label), prompt: requiredString(x.prompt) }));
  const runtime = rows(runtimes).find(x=>x.id===row.runtime_id);
  if (runtime) scoped(s,runtime);
  return { id, owner, role, archived, manager, editable: manager && !archived, canArchive: manager && (!row.system_key || row.system_key === 'mika'),
    ownerName: directory.find(x => x.user === owner)?.name || owner, name: requiredString(row.name), ownerCanShare: owner === s.userId && !archived,
    people: directory, mode, targets, starters, avatar: textField(row.avatar_url), args: args as string[],
    runtime: textField(row.runtime_id), provider: textField(runtime?.provider), serviceTier:textField(row.service_tier), model:textField(row.model),
    envCount: Number(row.custom_env_key_count ?? 0) };
}
export type AgentManagement = Awaited<ReturnType<typeof agentManagement>>;
export const avatars = Array.from('🐙🦊🦉🐝🐼🐸🐯🦁🐨🐵🐧🐳🦋🌞🌙⭐🔥⚡🍀🌈🚀🤖👾🧠').map(v => 'emoji:'+v);

export async function savePersona(s: ManagerScope, base: AgentManagement, draft: Pick<AgentManagement,'starters'|'avatar'>, live: Live) {
  const before = await agentManagement(s, base.id);
  if (!before.editable) throw new AuthError('forbidden');
  const starters = draft.starters.map(x => ({label:x.label.trim(),prompt:x.prompt.trim()}));
  if (starters.length>3 || starters.some(x => !x.label || !x.prompt || [...x.label].length>80 || [...x.prompt].length>4000)) throw new AuthError('request');
  const body: Record<string,unknown> = {};
  if (base.avatar !== draft.avatar) {
    if (base.avatar !== before.avatar) throw new AuthError('conflict');
    if (draft.avatar && !avatars.includes(draft.avatar)) throw new AuthError('request');
    body.avatar_url = draft.avatar;
  }
  if (!same(starters,base.starters)) {
    if (!same(base.starters,before.starters)) throw new AuthError('conflict');
    body.conversation_starters = starters;
  }
  if (!Object.keys(body).length) return;
  current(live);
  await managementRequest(s,agentRoute(base.id),'PUT',body);
  const saved = await agentManagement(s,base.id);
  if (('avatar_url' in body && saved.avatar !== draft.avatar) || ('conversation_starters' in body && !same(saved.starters,starters))) throw new AuthError('conflict');
}
export async function saveAccess(s: ManagerScope, base: AgentManagement, chosen: 'private'|'workspace'|'selected', people: string[], live: Live) {
  const before = await agentManagement(s,base.id);
  if (!before.ownerCanShare) throw new AuthError('forbidden');
  if (before.mode !== base.mode || !same(before.targets,base.targets)) throw new AuthError('conflict');
  const original = base.targets.filter(t => t.type==='member').map(t=>t.id);
  if (people.some(id => !original.includes(id) && !before.people.some(p=>p.user===id && p.role!=='guest'))) throw new AuthError('request');
  const targets: AgentInvocationTarget[] = chosen==='private' ? [] : chosen==='workspace' ? [{type:'workspace',id:s.workspace.id}] :
    [...new Set(people)].map(id=>({type:'member',id:pathId(id)}));
  if (chosen==='selected') targets.push(...before.targets.filter(t=>t.type==='team'));
  if (chosen==='selected' && !targets.length) throw new AuthError('request');
  const mode = chosen==='private' ? 'private' : 'public_to';
  current(live);
  await managementRequest(s,agentRoute(base.id),'PUT',{permission_mode:mode,invocation_targets:targets.map(t=>({target_type:t.type,target_id:t.id}))});
  const saved=await agentManagement(s,base.id);
  if (saved.mode!==mode || !same(saved.targets,targets.sort((a,b)=>(a.type+a.id).localeCompare(b.type+b.id)))) throw new AuthError('conflict');
}
export async function saveArgs(s: ManagerScope, base: AgentManagement, args: string[], live: Live) {
  const before = await agentManagement(s,base.id);
  if (!before.editable) throw new AuthError('forbidden');
  if (!same(before.args,base.args) || before.runtime!==base.runtime) throw new AuthError('conflict');
  if (!before.provider || before.provider==='qoder_cloud') throw new AuthError('request');
  if (args.some(a=>!a.trim() || a.includes('\0'))) throw new AuthError('request');
  current(live);
  await managementRequest(s,agentRoute(base.id),'PUT',{custom_args:args});
  if (!same((await agentManagement(s,base.id)).args,args)) throw new AuthError('conflict');
}
export async function archiveAgent(s:ManagerScope,id:string,archived:boolean,live:Live) {
  const before=await agentManagement(s,id);
  if (!before.manager || (archived && !before.canArchive)) throw new AuthError('forbidden');
  if (before.archived===archived) throw new AuthError('conflict');
  current(live);
  await managementRequest(s,agentRoute(id)+(archived?'/archive':'/restore'),'POST');
  if ((await agentManagement(s,id)).archived!==archived) throw new AuthError('conflict');
}
export async function archivedAgents(s:ManagerScope) {
  const {role}=await context(s);
  return rows(await managementRequest(s,'/api/agents?include_archived=true')).map(x=>scoped(s,x)).filter(x=>x.archived_at!=null)
    .map(x=>({id:pathId(x.id),name:requiredString(x.name),manager:isAdmin(role)||x.owner_id===s.userId}));
}
export async function agentSkills(s:ManagerScope,id:string) {
  const bound=rows(await managementRequest(s,agentRoute(id)+'/skills')).map(x=>{
    scoped(s,x);
    if(typeof x.enabled!=='boolean') throw new AuthError('protocol');
    return {id:pathId(x.id),name:requiredString(x.name),enabled:x.enabled};
  });
  const available=(await catalog(directoryScope(s),'skills')).filter(x=>!x.archived && !bound.some(b=>b.id===x.id));
  return {bound,available};
}
export async function bindSkill(s:ManagerScope,id:string,skill:string,was:boolean|undefined,to:boolean|undefined,live:Live) {
  if (!(await agentManagement(s,id)).editable) throw new AuthError('forbidden');
  const {bound,available}=await agentSkills(s,id);
  const previous=bound.find(x=>x.id===skill)?.enabled;
  if (previous!==was || (previous===undefined && !available.some(x=>x.id===skill))) throw new AuthError('conflict');
  if (previous===to) return;
  const route=agentRoute(id)+'/skills',key=pathId(skill);
  current(live);
  if (to===undefined) await managementRequest(s,route+'/'+key,'DELETE');
  else if (previous===undefined) await managementRequest(s,route+'/add','POST',{skill_ids:[key]});
  else await managementRequest(s,route+'/'+key+'/enabled','PUT',{enabled:to});
  if ((await agentSkills(s,id)).bound.find(x=>x.id===skill)?.enabled!==to) throw new AuthError('conflict');
}
export async function agentSquads(s:ManagerScope) { return (await catalog(directoryScope(s),'squads')).filter(squad=>!squad.archived); }
export async function agentSquad(s:ManagerScope,id:string,squad:string) {
  const a=directoryScope(s);
  const [agent,item,roster]=await Promise.all([agentManagement(s,id),detail(a,'squads',squad),squadRoster(a,squad)]);
  const role=roster.find(r=>r.type==='agent' && r.member===id)?.role;
  return { role, leader:item.leader===id, canEdit:!agent.archived && !item.archived && manages(agent.role,item.creator,s.userId) };
}
export async function bindSquad(s:ManagerScope,id:string,squad:string,was:string|undefined,to:string|undefined,live:Live) {
  const before=await agentSquad(s,id,squad);
  if (!before.canEdit || (to===undefined && before.leader)) throw new AuthError('forbidden');
  if (was!==before.role) throw new AuthError('conflict');
  const path='/api/squads/'+pathId(squad)+'/members', who={member_type:'agent',member_id:pathId(id)};
  current(live);
  if (to===undefined) await managementRequest(s,path,'DELETE',who);
  else if(was===undefined) await managementRequest(s,path,'POST',{...who,role:to.trim()});
  else await managementRequest(s,path+'/role','PATCH',{...who,role:to.trim()});
  if ((await agentSquad(s,id,squad)).role!==to?.trim()) throw new AuthError('conflict');
}
export const wakeScopes:Record<string,string>={active:'启用中',all:'全部',paused:'已暂停',disabled:'已停用',ended:'已结束'};
export async function agentWakeups(s:ManagerScope,id:string,scope:string,offset:number) {
  if (!Object.hasOwn(wakeScopes,scope) || !Number.isInteger(offset) || offset<0) throw new AuthError('request');
  const q=new URLSearchParams({agent_id:pathId(id),scope,limit:'25',offset:String(offset)});
  const page=object(await managementRequest(s,'/api/issue-wakeups?'+q));
  if (!Number.isSafeInteger(page.total) || Number(page.total)<0) throw new AuthError('protocol');
  const items=rows(page.items).map(x=>{
    if (x.agent_id!==id) throw new AuthError('protocol');
    return {id:pathId(x.id),issue:pathId(x.issue_id),identifier:textField(x.issue_identifier),title:requiredString(x.issue_title),
      kind:textField(x.kind),next:textField(x.next_fire_at),source:textField(x.source),runs:Number(x.runs_7d??0)};
  });
  return {items,total:Number(page.total)};
}
