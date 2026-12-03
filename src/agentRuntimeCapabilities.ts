import { AuthError } from './auth.ts';
import {agentManagement,agentRoute,current,directoryScope,managementRequest,type AgentManagement,type ManagerScope} from './agentManagementApi.ts';
import {readRuntimeInventory} from './agentMcpApi.ts';
import {effortModel,readAgentModelCatalog} from './agentModelCatalog.ts';
import {readMcpAgentRecord} from './workspaceMcpApi.ts';
import {rows,requiredString,textField} from './workspaces.ts';

type RuntimeSkill={key:string;root:string;plugin:string;name:string;description:string;runtime:string;provider:string;enabled:boolean;controllable:boolean};
function isEnabled(row:Record<string,unknown>,s:Pick<RuntimeSkill,'key'|'root'|'plugin'|'runtime'|'provider'>) {
  return !rows(row.disabled_runtime_skills ?? []).some(x=>x.runtime_id===s.runtime && x.provider===s.provider && x.key===s.key && x.root===s.root && textField(x.plugin)===s.plugin);
}
export async function runtimeSkills(s:ManagerScope,id:string,live:()=>boolean,pause?:()=>Promise<void>){
  const data=await readRuntimeInventory(directoryScope(s),id,live,pause);
  if(data.state!=='ready')return {state:data.state,items:[]};
  if(data.job.supported!==true)return {state:'unsupported' as const,items:[]};
  const items=rows(data.job.skills??[]).map((r):RuntimeSkill=>{
    const key=requiredString(r.key),root=textField(r.root);
    const item={runtime:data.runtimeId,provider:data.provider,root,key,plugin:textField(r.plugin),name:textField(r.name)||key,description:textField(r.description)};
    return {...item,enabled:isEnabled(data.agent,item),controllable:['claude','codex'].includes(item.provider) &&
      (['provider','universal'].includes(root) || (root==='plugin' && item.provider==='claude' && !!item.plugin))};
  });return {state:'ready' as const,items};
}
export async function toggleRuntimeSkill(s:ManagerScope,id:string,base:RuntimeSkill,live:()=>boolean){
  const a=directoryScope(s),access=await agentManagement(s,id);
  if(!access.editable || !base.controllable)throw new AuthError('forbidden');
  const {row}=await readMcpAgentRecord(a,id);
  if(access.runtime!==base.runtime || access.provider!==base.provider || row.runtime_id!==base.runtime || isEnabled(row,base)!==base.enabled)throw new AuthError('conflict');
  current(live);await managementRequest(s,agentRoute(id)+'/runtime-skills/enabled','PUT',{runtime_id:base.runtime,root:base.root,key:base.key,plugin:base.plugin,name:base.name,enabled:!base.enabled});
  const saved=await readMcpAgentRecord(a,id);if(saved.row.runtime_id!==base.runtime || isEnabled(saved.row,base)===base.enabled)throw new AuthError('conflict');
}
export async function tierChoices(s:ManagerScope,agent:AgentManagement,live:()=>boolean) {
  const choices=[{id:'',name:'沿用设备默认值'}];
  if(agent.provider!=='codex' || !agent.runtime)return choices;
  const catalog=await readAgentModelCatalog(s,agent.runtime,live);
  if(catalog.supported) {
    if(catalog.models.some(x=>x.explicitStandard)) choices.push({id:'default',name:'标准'});
    const model=effortModel(catalog,agent.provider,agent.model);
    for(const id of model?.tiers??[])if(!choices.some(x=>x.id===id))choices.push({id,name:id});
  }
  return choices;
}
export async function saveTier(s:ManagerScope,base:AgentManagement,tier:string,live:()=>boolean) {
  const fresh=await agentManagement(s,base.id);
  if(!fresh.editable || fresh.provider!=='codex')throw new AuthError('forbidden');
  if(fresh.model!==base.model || fresh.runtime!==base.runtime || fresh.serviceTier!==base.serviceTier)throw new AuthError('conflict');
  if(tier && !(await tierChoices(s,fresh,live)).some(x=>x.id===tier))throw new AuthError('request');
  current(live);await managementRequest(s,agentRoute(base.id),'PUT',{service_tier:tier});
  if((await agentManagement(s,base.id)).serviceTier!==tier)throw new AuthError('conflict');
}
