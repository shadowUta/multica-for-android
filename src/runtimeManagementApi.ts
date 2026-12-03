import {adminRequest,isAdmin,memberRole,members,workspaceRoute,type AdminScope} from './administrationApi.ts';
import {AuthError,object} from './auth.ts';
import {assertWorkspace,pathId,readRuntime,requiredString,rows,textField} from './workspaces.ts';
import {usageCost} from './usagePricing.ts';

const fail=(kind:'request'|'forbidden'|'missing'|'conflict'|'protocol')=>{throw new AuthError(kind);};
const route=(id:string)=>'/api/runtimes/'+pathId(id);
const profileRoute=(scope:AdminScope)=>workspaceRoute(scope)+'/runtime-profiles';
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
function stringList(raw:unknown) {
  if(!Array.isArray(raw) || raw.some(x=>typeof x!=='string'))return fail('protocol');
  return raw as string[];
}
function cap(raw:unknown) {return raw==null?null:typeof raw==='number' && Number.isInteger(raw) && raw>=1 && raw<=50?raw:fail('protocol');}
function expectLive(live:()=>boolean) {if(!live())throw new AuthError('sessionChange');}
function runtime(s:AdminScope,value:unknown) {
  const row=object(value), r=readRuntime(row,s.workspace,s.userId);
  const metadata=r.selectable && row.metadata && typeof row.metadata==='object' && !Array.isArray(row.metadata)?object(row.metadata):{};
  return {...r,id:pathId(r.id),daemon:textField(row.daemon_id),provider:textField(row.provider),mode:textField(row.runtime_mode),
    override:textField(row.custom_name),owner:textField(row.owner_id),visibility:textField(row.visibility),shared:stringList(row.shared_with ?? []).sort(),
    profile:textField(row.profile_id),concurrency:cap(row.max_concurrent_tasks),cli:textField(metadata.cli_version),lastSeen:r.selectable?r.lastSeen:'',device:r.selectable?r.device:''};
}
export type ManagedRuntime=ReturnType<typeof runtime>;
export type ProfileDraft={daemon:string;name:string;type:string;command:string;description:string;args:string[];enabled:boolean};
function profile(s:AdminScope,value:unknown) {
  const r=object(value);assertWorkspace(r,s.workspace);
  if(typeof r.enabled!=='boolean')return fail('protocol');
  return {id:pathId(r.id),updated:requiredString(r.updated_at),daemon:textField(r.daemon_id),name:requiredString(r.display_name),
    type:requiredString(r.runtime_type || r.protocol_family),family:requiredString(r.protocol_family),command:requiredString(r.command_name),
    description:textField(r.description),args:stringList(r.fixed_args),enabled:r.enabled,owner:textField(r.created_by)};
}
export type RuntimeProfile=ReturnType<typeof profile>;
async function devices(s:AdminScope){return rows(await adminRequest(s,'/api/runtimes')).map(r=>runtime(s,r));}
async function profiles(s:AdminScope){return rows(object(await adminRequest(s,profileRoute(s))).runtime_profiles).map(r=>profile(s,r));}
export async function runtimeCatalog(s:AdminScope) {
  const [people,items,definitions]=await Promise.all([members(s),devices(s),profiles(s)]);
  return {people,items,profiles:definitions,role:memberRole(people,s.userId)};
}
type Catalog=Awaited<ReturnType<typeof runtimeCatalog>>;
export const mayManage=(s:AdminScope,c:Catalog,r:ManagedRuntime)=>isAdmin(c.role)||r.owner===s.userId;
export const localMachines=(c:Catalog)=>c.items.filter((r,i,all)=>r.daemon && r.mode==='local' && all.findIndex(x=>x.mode==='local' && x.daemon===r.daemon)===i);
async function current(s:AdminScope,before:ManagedRuntime,live:()=>boolean,ownerOnly=false) {
  const c=await runtimeCatalog(s),r=c.items.find(v=>v.id===before.id);
  if(!r)return fail('missing');
  if(ownerOnly ? r.owner!==s.userId : !mayManage(s,c,r))return fail('forbidden');
  expectLive(live);return {r,c};
}
export async function saveRuntime(s:AdminScope,before:ManagedRuntime,name:string,concurrency:number|null,machine:boolean,live:()=>boolean) {
  const {r}=await current(s,before,live);
  name=name.trim();
  if([...name].length>100 || concurrency!==null && (!Number.isInteger(concurrency)||concurrency<1||concurrency>50))return fail('request');
  const body:Record<string,unknown>={};
  if(name!==before.override) {
    if(r.override!==before.override || r.daemon!==before.daemon)return fail('conflict');
    body.custom_name=name;if(machine && r.daemon)body.apply_to_machine=true;
  }
  if(concurrency!==before.concurrency) {if(r.concurrency!==before.concurrency)return fail('conflict');body.max_concurrent_tasks=concurrency;}
  if(!Object.keys(body).length)return;
  await adminRequest(s,route(r.id),'PATCH',body);
  const all=await devices(s),result=all.find(v=>v.id===r.id);
  if(!result || ('custom_name' in body && result.override!==name) || ('max_concurrent_tasks' in body && result.concurrency!==concurrency))return fail('conflict');
  if(body.apply_to_machine && all.some(v=>v.daemon===r.daemon && v.override!==name))return fail('conflict');
}
export type Impact={kind:'delete'|'visibility';runtimeId:string;agents:{id:string;name:string}[];tasks:string[];shared:string[]};
function impact(error:unknown,id:string,kind:Impact['kind'],shared:string[]) {
  if(!(error instanceof AuthError) || error.kind!=='conflict' || !error.http?.body)throw error;
  const p=object(error.http.body),del=kind==='delete';
  const codes=del?['runtime_has_active_agents','runtime_delete_plan_changed']:['runtime_has_nonowner_dependents','runtime_access_revocation_plan_changed'];
  if(!codes.includes(textField(p.code)))throw error;
  const agents=rows(del?p.active_agents:p.nonowner_agents).map(a=>({id:pathId(a.id),name:requiredString(a.name)}));
  const tasks=del?[]:stringList(p.active_task_ids).map(pathId);
  if(new Set(agents.map(a=>a.id)).size!==agents.length || new Set(tasks).size!==tasks.length)return fail('protocol');
  return {kind,runtimeId:id,agents,tasks,shared};
}
export async function changeRuntimeAccess(s:AdminScope,before:ManagedRuntime,visibility:'private'|'public',users:string[],live:()=>boolean,plan?:Impact) {
  const {r,c}=await current(s,before,live,true);
  const shared=visibility==='private'?[...new Set(users)].sort():[];
  if(shared.some(id=>id===s.userId || !c.people.some(m=>m.user===id)))return fail('request');
  if(r.visibility!==before.visibility || !same(r.shared,before.shared))return fail('conflict');
  if(visibility===r.visibility && same(shared,r.shared))return;
  if(plan && (plan.kind!=='visibility'||plan.runtimeId!==r.id||visibility!=='private'||!same(plan.shared,shared)))return fail('request');
  try {
    if(!plan)await adminRequest(s,route(r.id),'PATCH',{visibility,shared_with:shared});
    else await adminRequest(s,route(r.id)+'/revoke-workspace-access','POST',{expected_nonowner_agent_ids:plan.agents.map(a=>a.id),
      expected_task_ids:plan.tasks,shared_with:shared});
  } catch(e){return impact(e,r.id,'visibility',shared);}
  const found=(await devices(s)).find(i=>i.id===r.id);
  if(!found || found.visibility!==visibility || !same(found.shared,shared))return fail('conflict');
}
export async function deleteRuntime(s:AdminScope,before:ManagedRuntime,live:()=>boolean,plan?:Impact) {
  const {r}=await current(s,before,live);
  if(r.profile || r.provider==='qoder_cloud')return fail('request');
  if(plan && (plan.kind!=='delete'||plan.runtimeId!==r.id))return fail('request');
  try {
    if(!plan)await adminRequest(s,route(r.id),'DELETE');
    else await adminRequest(s,route(r.id)+'/unbind-agents-and-delete','POST',{expected_active_agent_ids:plan.agents.map(a=>a.id)});
  }catch(e){return impact(e,r.id,'delete',[]);}
  if((await devices(s)).some(i=>i.id===r.id))return fail('conflict');
}
export const runtimeTypes=['claude','codebuddy','codex','copilot','opencode','codearts','deveco','openclaw','hermes','pi','cursor','kimi','reasonix','dsh','dim','kiro','antigravity','qoder','qoderclicn','traecli','grok','qwen','qwenpaw','droid','amp','mcode','muse','devin','zeroclaw','zcode','omp'];
export async function saveProfile(s:AdminScope,before:RuntimeProfile|undefined,draft:ProfileDraft,live:()=>boolean) {
  const c=await runtimeCatalog(s);
  if(!isAdmin(c.role))return fail('forbidden');
  if(before && !c.profiles.some(p=>p.id===before.id && p.updated===before.updated))return fail('conflict');
  if(!draft.name.trim() || !draft.command.trim() || /[\s\0]/.test(draft.command.trim()) || draft.args.some(a=>!a.trim() || a.includes('\0')))return fail('request');
  if(!before || before.daemon!==draft.daemon) {
    if(!localMachines(c).some(m=>m.daemon===draft.daemon))return fail('request');
  }
  if(before && before.type!==draft.type || !before && !runtimeTypes.includes(draft.type))return fail('request');
  if(!before && c.profiles.some(p=>p.daemon===draft.daemon && p.name===draft.name.trim()))return fail('conflict');
  const body:Record<string,unknown>={};
  for(const [field,key] of [['daemon_id','daemon'],['display_name','name'],['command_name','command'],['description','description'],['fixed_args','args'],['enabled','enabled']] as const) {
    const value=key==='name'||key==='command'?draft[key].trim():draft[key];
    if(!before||!same(value,before[key]))body[field]=value;
  }
  if(!before)body.runtime_type=draft.type;
  if(!Object.keys(body).length)return;
  expectLive(live);
  const result=profile(s,await adminRequest(s,profileRoute(s)+(before?'/'+pathId(before.id):''),before?'PATCH':'POST',body));
  const saved=(await profiles(s)).find(p=>p.id===result.id);
  if(!saved || before && result.id!==before.id || saved.updated!==result.updated || saved.name!==draft.name.trim() ||
    saved.command!==draft.command.trim() || saved.daemon!==draft.daemon || saved.enabled!==draft.enabled || !same(saved.args,draft.args))return fail('conflict');
  return saved;
}
export async function deleteProfile(s:AdminScope,before:RuntimeProfile,live:()=>boolean) {
  const c=await runtimeCatalog(s);
  if(!isAdmin(c.role))return fail('forbidden');
  if(!c.profiles.some(p=>p.id===before.id && p.updated===before.updated))return fail('conflict');
  expectLive(live);await adminRequest(s,profileRoute(s)+'/'+pathId(before.id),'DELETE');
  if((await profiles(s)).some(p=>p.id===before.id))return fail('conflict');
}
function update(raw:unknown) {
  const r=object(raw);
  if(typeof r.cancellable!=='boolean')return fail('protocol');
  return {id:pathId(r.id),runtime:pathId(r.runtime_id),status:requiredString(r.status),version:requiredString(r.target_version),cancellable:r.cancellable};
}
export type Update=ReturnType<typeof update>;
export function newerVersion(target:string,installed:string) {
  const parts=(v:string)=>/^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const a=parts(target),b=parts(installed);
  if(!a || !b)return false;
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i];
  return false;
}
export async function runtimeUpdate(s:AdminScope,before:ManagedRuntime,target:string|Update,live:()=>boolean) {
  const {r,c}=await current(s,before,live);
  if(!r.selectable || r.mode!=='local')return fail('forbidden');
  const sibling=(id:string)=>id===r.id || !!r.daemon && c.items.some(v=>v.id===id && v.daemon===r.daemon);
  const active=object(await adminRequest(s,route(r.id)+'/update')).update;
  expectLive(live);
  if(typeof target==='string') {
    if(r.status!=='online' || !newerVersion(target.trim(),r.cli) || active!=null)return fail('conflict');
    const saved=update(await adminRequest(s,route(r.id)+'/update','POST',{target_version:target.trim(),queue_when_busy:true}));
    if(saved.runtime!==r.id || saved.version!==target.trim())return fail('protocol');
    return saved;
  }
  if(active==null || !sibling(target.runtime))return fail('conflict');
  const currentUpdate=update(active);
  if(currentUpdate.id!==target.id || !currentUpdate.cancellable)return fail('conflict');
  const saved=update(await adminRequest(s,route(r.id)+'/update/'+pathId(target.id)+'/cancel','POST'));
  if(saved.id!==target.id || saved.status!=='cancelled')return fail('protocol');
  return saved;
}
const nonnegative=(v:unknown)=>typeof v==='number' && Number.isFinite(v) && v>=0?v:fail('protocol');
export async function runtimeDiagnostics(s:AdminScope,r:ManagedRuntime,requestId?:string) {
  const current=(await devices(s)).find(v=>v.id===r.id);
  if(!current?.selectable)return fail('forbidden');
  const url=route(r.id);
  const [limits,activity,usage,active]=await Promise.all([adminRequest(s,url+'/rate-limits'),adminRequest(s,url+'/activity'),
    adminRequest(s,url+'/usage?days=7&tz='+encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')),adminRequest(s,url+'/update')]);
  const snap=object(limits).rate_limits, windows=snap==null?[]:rows(object(snap).windows ?? []).map(row=>({kind:textField(row.kind),
    percent:row.used_percent==null?null:nonnegative(row.used_percent),status:textField(row.status),reset:textField(row.resets_at)}));
  const eventCount=rows(activity).reduce((n,row)=>n+nonnegative(row.count),0);
  let tokens=0,cost=0,unpriced=false;
  for(const row of rows(usage)){
    const total={input:nonnegative(row.input_tokens),output:nonnegative(row.output_tokens),cacheRead:nonnegative(row.cache_read_tokens),cacheWrite:nonnegative(row.cache_write_tokens)};
    tokens+=Object.values(total).reduce((n,v)=>n+v,0);
    const ticks=nonnegative(row.cost_usd_ticks ?? 0);
    const field=(key:string,v:number)=>nonnegative(row.uncosted_input_tokens===undefined?(ticks?0:v):(row['uncosted_'+key] ?? 0));
    const value=usageCost(textField(row.model),textField(row.provider),ticks,{input:field('input_tokens',total.input),output:field('output_tokens',total.output),
      cacheRead:field('cache_read_tokens',total.cacheRead),cacheWrite:field('cache_write_tokens',total.cacheWrite)},total);
    cost+=value.usd;unpriced ||= value.unpriced;
  }
  let latest=object(active).update;
  if(!latest && requestId) {
    try {latest=await adminRequest(s,url+'/update/'+pathId(requestId));}
    catch(error){if(!(error instanceof AuthError && error.kind==='missing'))throw error;}
  }
  return {windows,eventCount,tokens,cost,unpriced,latest:latest?update(latest):undefined};
}
