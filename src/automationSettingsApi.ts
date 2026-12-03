import {adminRequest,isAdmin,memberRole,members,type AdminScope} from './administrationApi.ts';
import {AuthError,object} from './auth.ts';
import {listProjects} from './projects.ts';
import {assertWorkspace,pathId,requiredString,rows,textField} from './workspaces.ts';
import type {HistoryKind} from './autopilots.ts';

const root='/api/autopilots';
const route=(id:string)=>root+'/'+pathId(id);
const fail=(kind:'protocol'|'request'|'missing'|'conflict'|'forbidden')=>{throw new AuthError(kind);};
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const liveNow=(live:()=>boolean)=>{if(!live())throw new AuthError('sessionChange');};
const equalIds=(a:string[],b:string[])=>same([...a].sort(),[...b].sort());
export type Scalar=string|number|boolean;
export type Condition={path:string;op:string;value?:Scalar;values?:Scalar[];ignore_case?:boolean};
export type Filter={event:string;actions?:string[];conditions?:Condition[]};
function filters(raw:unknown):Filter[] {
  return rows(raw ?? []).map(r=>{
    const event=requiredString(r.event);
    const strings=(v:unknown)=>Array.isArray(v) && v.every(s=>typeof s==='string')?v as string[]:fail('protocol');
    const scalar=(v:unknown):Scalar=>typeof v==='boolean'||typeof v==='string'||typeof v==='number' && Number.isFinite(v)?v:fail('protocol');
    const conditions=rows(r.conditions ?? []).map(c=>{
      const op=requiredString(c.op),path=requiredString(c.path);
      if(!['exists','contains','equals','not_equals','in'].includes(op))return fail('protocol');
      return {op,path,...(c.value!=null?{value:scalar(c.value)}:{}),...(Array.isArray(c.values)?{values:c.values.map(scalar)}:{}),...(c.ignore_case===true?{ignore_case:true}:{})};
    });
    return {event,...(r.actions?{actions:strings(r.actions)}:{}),...(conditions.length?{conditions}:{})};
  });
}
function trigger(id:string,value:unknown) {
  const r=object(value);
  if(r.autopilot_id!==id || typeof r.enabled!=='boolean')return fail('protocol');
  return {id:pathId(r.id),kind:requiredString(r.kind),label:textField(r.label),enabled:r.enabled,updated:requiredString(r.updated_at),
    cron:textField(r.cron_expression),zone:textField(r.timezone),provider:textField(r.provider),signed:r.has_signing_secret===true,
    filters:filters(r.event_filters),next:textField(r.next_run_at)};
}
export type Trigger=ReturnType<typeof trigger>;
export type TriggerDraft=Pick<Trigger,'kind'|'label'|'cron'|'zone'|'provider'|'filters'>;
async function rawRule(s:AdminScope,id:string) {
  const body=object(await adminRequest(s,route(id))),r=object(body.autopilot);
  assertWorkspace(r,s.workspace);if(r.id!==id)return fail('protocol');
  return {body,r};
}
export async function automationSettings(s:AdminScope,id:string) {
  const {body,r}=await rawRule(s,id);
  return {id,writable:r.can_write===true,manage:r.can_manage_access===true,title:requiredString(r.title),updated:requiredString(r.updated_at),
    owner:textField(r.created_by_id),mode:textField(r.execution_mode),project:textField(r.project_id),targetType:textField(r.assignee_type)||'agent',
    target:textField(r.assignee_id),template:textField(r.issue_title_template),subscribers:rows(r.subscribers ?? []).map(p=>pathId(p.user_id)),
    collaborators:rows(body.collaborators ?? []).map(p=>pathId(p.user_id)),triggers:rows(body.triggers).map(t=>trigger(id,t))};
}
export type AutomationSettings=Awaited<ReturnType<typeof automationSettings>>;
export async function automationChoices(s:AdminScope) {
  const getProjects=async()=>{
    const choices:{id:string;name:string}[]=[];let offset:number|undefined=0;
    while(offset!==undefined){const p=await listProjects(s.connection,s.workspace,offset);choices.push(...p.projects.map(v=>({id:v.id,name:v.title})));offset=p.nextOffset;}
    return choices;
  };
  const [people,projects,...targets]=await Promise.all([members(s),getProjects(),...['agent','squad'].map(async type=>
    rows(await adminRequest(s,'/api/'+type+'s')).filter(a=>!a.archived_at).map(a=>{assertWorkspace(a,s.workspace);return {type,id:pathId(a.id),name:requiredString(a.name)};}))] as const);
  return {people,projects,targets:targets.flat()};
}
async function writable(s:AdminScope,id:string,live:()=>boolean) {
  const r=await automationSettings(s,id);if(!r.writable)return fail('forbidden');liveNow(live);return r;
}
async function checkTrigger(s:AdminScope,id:string,base:Trigger,live:()=>boolean) {
  const current=(await writable(s,id,live)).triggers.find(t=>t.id===base.id);
  if(!current)return fail('missing');if(current.updated!==base.updated)return fail('conflict');return current;
}
export async function cronPreview(s:AdminScope,cron:string,zone:string) {
  const q=new URLSearchParams({expr:cron.trim(),tz:zone.trim()});
  const r=object(await adminRequest(s,root+'/cron-preview?'+q.toString()));
  if(!Array.isArray(r.next_runs)||r.next_runs.some(v=>typeof v!=='string'||!Number.isFinite(Date.parse(v))))return fail('protocol');
  return r.next_runs as string[];
}
export async function saveTrigger(s:AdminScope,id:string,draft:TriggerDraft,base:Trigger|undefined,live:()=>boolean) {
  const current=await writable(s,id,live);
  if(base && !current.triggers.some(t=>t.id===base.id && t.updated===base.updated && t.kind===draft.kind))return fail('conflict');
  const body:Record<string,unknown>={};
  if(!base)body.kind=draft.kind;
  if(!base || draft.label!==base.label)body.label=draft.label;
  if(draft.kind==='webhook'){
    if(!base)body.provider=draft.provider;
    const f=filters(draft.filters);
    if(!base || !same(f,base.filters))body.event_filters=f;
  }else if(draft.kind==='schedule'){
    if(!base || draft.cron!==base.cron)body.cron_expression=draft.cron.trim();
    if(!base || draft.zone!==base.zone)body.timezone=draft.zone.trim();
    if('cron_expression' in body || 'timezone' in body)await cronPreview(s,draft.cron,draft.zone);
  }else if(!base || draft.kind!=='api')return fail('request');
  if(!Object.keys(body).length)return;
  liveNow(live);
  const v=trigger(id,await adminRequest(s,route(id)+'/triggers'+(base?'/'+pathId(base.id):''),base?'PATCH':'POST',body));
  const saved=(await automationSettings(s,id)).triggers.find(x=>x.id===v.id);
  if(!saved||base && v.id!==base.id||saved.kind!==draft.kind||saved.label!==draft.label||saved.updated!==v.updated)return fail('conflict');
  return saved;
}
export type TriggerAction='toggle'|'delete'|'rotate'|'secret';
export async function editTrigger(s:AdminScope,id:string,base:Trigger,command:TriggerAction,live:()=>boolean,secret='') {
  const b=await checkTrigger(s,id,base,live),url=route(id)+'/triggers/'+pathId(b.id);
  if((command==='rotate'||command==='secret') && b.kind!=='webhook')return fail('request');
  if(command==='secret' && secret.trim() && encodeURIComponent(secret.trim()).replace(/%[0-9a-f]{2}/gi,'x').length<16)return fail('request');
  if(command==='delete')await adminRequest(s,url,'DELETE');
  else {
    const value=command==='toggle'?await adminRequest(s,url,'PATCH',{enabled:!b.enabled}):
      command==='rotate'?await adminRequest(s,url+'/rotate-webhook-token','POST'):
        await adminRequest(s,url+'/signing-secret','PUT',{signing_secret:secret.trim()});
    const saved=trigger(id,value);if(saved.id!==base.id)return fail('protocol');
  }
  const after=(await automationSettings(s,id)).triggers.find(t=>t.id===base.id);
  if(command==='delete'?!!after:!after || command==='toggle' && after.enabled===b.enabled || command==='secret' && after.signed!==!!secret.trim())return fail('conflict');
}
export async function webhookAddress(s:AdminScope,id:string,target:string,origin:string) {
  const {body,r}=await rawRule(s,id);
  if(r.can_write!==true)return fail('forbidden');
  const t=rows(body.triggers).find(row=>row.id===target && row.autopilot_id===id && row.kind==='webhook');
  if(!t)return fail('missing');
  const token=requiredString(t.webhook_token),path='/api/webhooks/autopilots/'+token;
  if(!/^[a-zA-Z0-9_-]+$/.test(token) || t.webhook_path && t.webhook_path!==path)return fail('protocol');
  // The configured service may publish its ingress on a different HTTPS origin.
  const external=textField(t.webhook_url);
  const url=new URL(external || path,origin);
  if(url.pathname!==path || url.search || url.hash || url.username || url.password ||
    url.protocol!=='https:' && url.origin!==new URL(origin).origin)return fail('protocol');
  return url.toString();
}
export type TargetDraft=Pick<AutomationSettings,'target'|'targetType'|'project'|'mode'|'template'|'subscribers'>;
export async function saveTarget(s:AdminScope,b:AutomationSettings,d:TargetDraft,live:()=>boolean) {
  const current=await writable(s,b.id,live);if(b.updated!==current.updated)return fail('conflict');
  if(!['run_only','create_issue'].includes(d.mode) || !['agent','squad'].includes(d.targetType))return fail('request');
  const body:Record<string,unknown>={};
  if(d.target!==b.target || d.targetType!==b.targetType){body.assignee_type=d.targetType;body.assignee_id=pathId(d.target);}
  if(d.project!==b.project)body.project_id=d.project?pathId(d.project):null;
  if(d.mode!==b.mode)body.execution_mode=d.mode;
  if(d.template!==b.template)body.issue_title_template=d.template||null;
  if(!equalIds(d.subscribers,b.subscribers))body.subscribers=[...new Set(d.subscribers)].map(uid=>({user_type:'member',user_id:pathId(uid)}));
  if(!Object.keys(body).length)return;
  await adminRequest(s,route(b.id),'PATCH',body);
  const v=await automationSettings(s,b.id);
  if(v.mode!==d.mode || v.project!==d.project || v.target!==d.target || v.targetType!==d.targetType || v.template!==d.template || !equalIds(v.subscribers,d.subscribers))return fail('conflict');
}
export async function changeCollaborator(s:AdminScope,base:AutomationSettings,user:string,add:boolean,live:()=>boolean) {
  const v=await writable(s,base.id,live);if(!v.manage)return fail('forbidden');
  if(!equalIds(base.collaborators,v.collaborators))return fail('conflict');
  if(v.collaborators.includes(user)===add)return;
  const url=route(v.id)+'/collaborators';
  await adminRequest(s,add?url:url+'/'+pathId(user),add?'POST':'DELETE',add?{user_id:pathId(user)}:undefined);
  if((await automationSettings(s,v.id)).collaborators.includes(user)!==add)return fail('conflict');
}
export async function deleteRule(s:AdminScope,base:AutomationSettings,live:()=>boolean) {
  const v=await writable(s,base.id,live);if(v.updated!==base.updated)return fail('conflict');
  await adminRequest(s,route(v.id),'DELETE');
  const items=rows(object(await adminRequest(s,root)).autopilots);
  if(items.some(row=>row.id===v.id))return fail('conflict');
}
export async function historyDetail(s:AdminScope,id:string,kind:HistoryKind,item:string) {
  const r=object(await adminRequest(s,route(id)+'/'+kind+'/'+pathId(item)));
  if(r.id!==item || r.autopilot_id!==id)return fail('protocol');
  if(kind==='deliveries')assertWorkspace(r,s.workspace);
  return {status:requiredString(r.status),source:textField(r.source ?? r.event),action:textField(r.action),reason:textField(r.reason_code ?? r.failure_reason),
    signature:textField(r.signature_status),attempts:typeof r.attempt_count==='number'?r.attempt_count:undefined,
    response:typeof r.response_status==='number'?r.response_status:undefined,issue:textField(r.issue_id),task:textField(r.task_id),
    time:textField(r.received_at ?? r.triggered_at),completed:textField(r.completed_at ?? r.last_attempt_at),run:textField(r.autopilot_run_id)};
}
export async function wakeupDefaults(s:AdminScope) {
  const [raw,people]=await Promise.all([adminRequest(s,'/api/system-wakeups'),members(s)]);
  const rules=rows(raw).map(r=>{
    if(typeof r.enabled!=='boolean' || !Number.isInteger(r.customized))return fail('protocol');
    return {key:pathId(r.rule),enabled:r.enabled,text:textField(r.instruction),builtin:textField(r.builtin_instruction),customized:Number(r.customized)};
  });
  return {rules,admin:isAdmin(memberRole(people,s.userId))};
}
export type WakeRule=Awaited<ReturnType<typeof wakeupDefaults>>['rules'][number];
export async function saveWakeupDefault(s:AdminScope,before:WakeRule,enabled:boolean,text:string,live:()=>boolean) {
  const d=await wakeupDefaults(s);
  if(!d.admin || before.key!=='child_done')return fail('forbidden');
  const current=d.rules.find(r=>r.key===before.key);
  if(!current || current.enabled!==before.enabled || current.text!==before.text)return fail('conflict');
  liveNow(live);await adminRequest(s,'/api/system-wakeups/'+pathId(before.key),'PUT',{enabled,instruction:text});
  const after=(await wakeupDefaults(s)).rules.find(r=>r.key===before.key);
  if(after?.enabled!==enabled || after.text!==text.trim())return fail('conflict');
}
