import { AuthError, object } from './auth.ts';
import { agentManagement, agentRoute, current, managementRequest, same, type ManagerScope } from './agentManagementApi.ts';
import { assertWorkspace, pathId, requiredString, rows, textField } from './workspaces.ts';

const record=(v:unknown)=>v==null?{}:object(v);
type Raw=Record<string,unknown>;
export type ClawDraft={mode:'local'|'gateway';model:string;host:string;port:string;tls:boolean;hasToken:boolean};
export type QoderDraft={identity:string;url:string;ref:string};
function clawProjection(raw:Raw):ClawDraft {
  const g=record(raw.gateway);
  return {mode:raw.mode==='gateway'?'gateway':'local',model:textField(raw.model_override),host:textField(g.host),
    port:typeof g.port==='number'?String(g.port):'',tls:g.tls===true,hasToken:typeof g.token==='string' && !!g.token};
}
function qoderProjection(raw:Raw):QoderDraft {
  const repo=record(raw.repository);
  return {identity:textField(raw.qoder_agent_id),url:textField(repo.url),ref:textField(repo.ref)};
}
async function loaded(s:ManagerScope,id:string,provider:string) {
  const agent=await agentManagement(s,id);
  if (!agent.editable || agent.provider!==provider) throw new AuthError('forbidden');
  const row=object(await managementRequest(s,agentRoute(id)));
  assertWorkspace(row,s.workspace);
  if(row.id!==id || row.runtime_id!==agent.runtime || row.archived_at) throw new AuthError('conflict');
  return {raw:record(row.runtime_config),runtime:agent.runtime};
}
export async function openClawConfig(s:ManagerScope,id:string) {
  const {raw,runtime}=await loaded(s,id,'openclaw');return {runtime,...clawProjection(raw)};
}
function replaceKey(map:Raw,key:string,value:unknown) {
  if (value===undefined || value==='') delete map[key]; else map[key]=value;
}
export async function saveOpenClaw(s:ManagerScope,id:string,base:ClawDraft&{runtime:string},draft:ClawDraft,token:string|undefined,live:()=>boolean) {
  const {raw,runtime}=await loaded(s,id,'openclaw');
  if (runtime!==base.runtime || !same(clawProjection(raw),clawProjectionFromBase(base))) throw new AuthError('conflict');
  const model=draft.model.trim(),host=draft.host.trim(),port=draft.port.trim();
  if (model.includes('\0') || token==='***' || (draft.mode==='gateway' && port && (!/^\d+$/.test(port) || Number(port)<1 || Number(port)>65535))) throw new AuthError('request');
  const next={...raw,mode:draft.mode};
  replaceKey(next,'model_override',model);
  let expected:ClawDraft={mode:draft.mode,model,host:'',port:'',tls:false,hasToken:false};
  if (draft.mode==='gateway') {
    const gateway={...record(raw.gateway)};
    replaceKey(gateway,'host',host);replaceKey(gateway,'port',port?Number(port):undefined);
    replaceKey(gateway,'tls',draft.tls || undefined);replaceKey(gateway,'token',token===undefined?(base.hasToken?'***':undefined):token);
    replaceKey(next,'gateway',Object.keys(gateway).length?gateway:undefined);
    expected={...expected,host,port:port?String(Number(port)):'',tls:draft.tls,hasToken:token===undefined?base.hasToken:!!token};
  } else if (base.mode==='gateway') replaceKey(next,'gateway',undefined);
  else expected={...expected,host:base.host,port:base.port,tls:base.tls,hasToken:base.hasToken};
  current(live);
  await managementRequest(s,agentRoute(id),'PUT',{runtime_config:next});
  const saved=await openClawConfig(s,id);
  if (saved.runtime!==runtime || !same(clawProjectionFromBase(saved),expected)) throw new AuthError('conflict');
}
function clawProjectionFromBase({mode,model,host,port,tls,hasToken}:ClawDraft):ClawDraft {return {mode,model,host,port,tls,hasToken};}
export async function qoderCatalog(s:ManagerScope) {
  const raw=object(await managementRequest(s,'/api/workspaces/'+pathId(s.workspace.id)+'/qoder/agents'));
  return rows(raw.items).map(x=>({id:requiredString(x.id),name:textField(x.name)||requiredString(x.id)}));
}
export async function qoderConfig(s:ManagerScope,id:string) {
  const {raw,runtime}=await loaded(s,id,'qoder_cloud');return {runtime,...qoderProjection(raw)};
}
export async function saveQoder(s:ManagerScope,id:string,base:QoderDraft&{runtime:string},draft:QoderDraft,live:()=>boolean) {
  const {runtime,raw}=await loaded(s,id,'qoder_cloud');
  if (runtime!==base.runtime || !same(qoderProjection(raw),{identity:base.identity,url:base.url,ref:base.ref})) throw new AuthError('conflict');
  const identity=draft.identity.trim(),url=draft.url.trim(),ref=url?draft.ref.trim():'';
  if (!identity || (identity!==base.identity && !(await qoderCatalog(s)).some(x=>x.id===identity))) throw new AuthError('request');
  const next={...raw,qoder_agent_id:identity};replaceKey(next,'repository',url?{...record(raw.repository),url,ref}:undefined);
  current(live);await managementRequest(s,agentRoute(id),'PUT',{runtime_config:next});
  if (!same(await qoderConfig(s,id),{runtime,identity,url,ref})) throw new AuthError('conflict');
}
