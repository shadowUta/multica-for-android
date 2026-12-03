import { AuthError, object } from './auth.ts';
import { agentManagement, agentRoute, current, managementRequest, type ManagerScope } from './agentManagementApi.ts';

type Digest = (text:string)=>Promise<string>;
export type EnvKeys = { name:string; revision:string }[];
async function auditedEnv(s:ManagerScope,id:string) {
  const agent=await agentManagement(s,id);
  if (!agent.editable || agent.provider==='qoder_cloud') throw new AuthError('forbidden');
  const response=object(await managementRequest(s,agentRoute(id)+'/env'));
  if (response.agent_id!==id) throw new AuthError('protocol');
  const map=Object.entries(object(response.custom_env ?? {}));
  return map.map(([key,value]):[string,string]=>{
    if(typeof value!=='string') throw new AuthError('protocol');
    return [key,value];
  });
}
// Values returned by the audited endpoint stay out of component state and local storage.
export async function envKeys(s:ManagerScope,id:string,digest:Digest):Promise<EnvKeys> {
  return Promise.all((await auditedEnv(s,id)).map(async ([name,value])=>({name,revision:await digest(value)})));
}
export async function changeEnv(s:ManagerScope,id:string,base:EnvKeys,key:string,value:string|undefined,digest:Digest,live:()=>boolean) {
  if (!key || key.includes('=') || key.includes('\0') || value==='****' || value?.includes('\0')) throw new AuthError('request');
  const before=await auditedEnv(s,id);
  const old=before.find(([name])=>name===key);
  const expected=base.find(x=>x.name===key);
  if ((old?await digest(old[1]):undefined)!==expected?.revision || (!old && value===undefined)) throw new AuthError('conflict');
  // The server treats **** as keep-current and replaces the remaining key set.
  const retained=before.filter(([name])=>name!==key).map(([name])=>[name,'****']);
  if (value!==undefined) retained.push([key,value]);
  current(live);
  const saved=object(await managementRequest(s,agentRoute(id)+'/env','PUT',{custom_env:Object.fromEntries(retained)}));
  if (saved.agent_id!==id) throw new AuthError('protocol');
  const verified=await envKeys(s,id,digest);
  if (verified.find(v=>v.name===key)?.revision !== (value===undefined?undefined:await digest(value))) throw new AuthError('conflict');
  return verified;
}
