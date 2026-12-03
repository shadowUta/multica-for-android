import {adminRequest,isAdmin,workspaceRoute,type AdminScope} from './administrationApi.ts';
import {AuthError,object} from './auth.ts';
import {agentsForApps,checkLive,externalConsentUrl,integrationRole} from './connectedApps.ts';
import {assertWorkspace,pathId,requiredString,rows,textField} from './workspaces.ts';

export const channelNames={slack:'Slack',lark:'飞书 / Lark',dingtalk:'钉钉',wecom:'企业微信',weixin:'微信',telegram:'Telegram'};
export type Channel=keyof typeof channelNames;
const personalAgentChannels:Channel[]=['lark','dingtalk','weixin'];
export const channelFields:Partial<Record<Channel,{key:string;name:string;secret?:boolean;optional?:boolean}[]>>={
  slack:[{key:'bot_token',name:'机器人令牌',secret:true},{key:'app_token',name:'应用级令牌',secret:true}],
  telegram:[{key:'bot_token',name:'机器人令牌',secret:true}],
  dingtalk:[{key:'client_id',name:'AppKey（Client ID）'},{key:'client_secret',name:'AppSecret',secret:true}],
  wecom:[{key:'bot_id',name:'机器人 ID'},{key:'secret',name:'机器人密钥',secret:true},{key:'bot_name',name:'机器人名称（可选）',optional:true}],
};
const base=(s:AdminScope,c:Channel)=>workspaceRoute(s)+'/'+c;
function installed(s:AdminScope,r:Record<string,unknown>) {
  assertWorkspace(r,s.workspace);
  return {id:pathId(r.id),agent:pathId(r.agent_id),name:textField(r.bot_name)||textField(r.bot_username)||textField(r.team_id)||textField(r.app_id)||textField(r.bot_id),
    status:requiredString(r.status),at:textField(r.installed_at),region:textField(r.region)};
}
export async function readChannel(s:AdminScope,c:Channel) {
  const [role,agents,raw]=await Promise.all([integrationRole(s),agentsForApps(s),adminRequest(s,base(s,c)+'/installations')]);
  const row=object(raw),admin=isAdmin(role);
  if(typeof row.configured!=='boolean')throw new AuthError('protocol');
  return {admin,agents:agents.map(a=>({...a,editable:admin||personalAgentChannels.includes(c)&&a.editable})),
    installations:rows(row.installations).map(r=>installed(s,r)),configured:row.configured,
    install:row.configured&&row.install_supported===true,scan:row.configured&&row.scan_install_supported===true};
}
export type ChannelInstallation=ReturnType<typeof installed>;
async function requireInstall(s:AdminScope,c:Channel,agent:string) {
  const current=await readChannel(s,c);
  if(!current.install)throw new AuthError('missing');
  if(!current.agents.some(a=>a.id===agent&&a.editable))throw new AuthError('forbidden');
  return current;
}
export async function registerChannel(s:AdminScope,c:Channel,agent:string,values:Record<string,string>,live:()=>boolean) {
  await requireInstall(s,c,agent);
  const fields=channelFields[c];
  if(!fields||fields.some(f=>!f.optional&&!values[f.key]?.trim()))throw new AuthError('request');
  const body=Object.fromEntries(fields.filter(f=>values[f.key]?.trim()).map(f=>[f.key,values[f.key].trim()]));
  checkLive(live);
  const result=object(await adminRequest(s,base(s,c)+(c==='telegram'?'/install':'/install/byo')+'?agent_id='+pathId(agent),'POST',body));
  if(installed(s,result).agent!==agent)throw new AuthError('protocol');
}
export async function disconnectChannel(s:AdminScope,c:Channel,entry:ChannelInstallation,live:()=>boolean) {
  const data=await readChannel(s,c);
  if(!data.admin&&!data.agents.some(a=>a.id===entry.agent&&a.editable))throw new AuthError('forbidden');
  const existing=data.installations.find(i=>i.id===entry.id);
  if(!existing||existing.agent!==entry.agent||existing.status!==entry.status)throw new AuthError('conflict');
  checkLive(live);await adminRequest(s,base(s,c)+'/installations/'+pathId(entry.id),'DELETE');
}
export type ScanChannel='lark'|'wecom'|'weixin';
export type ScanSession={kind:ScanChannel;id:string;agent:string;url:string;status:string;delay:number;expires:string};
function scanPart(r:Record<string,unknown>,fallback:string) {
  const delay=Number(r.poll_interval_seconds??3);
  return {status:textField(r.status)||fallback,url:r.qr_code_url?externalConsentUrl(r.qr_code_url):'',
    delay:Number.isFinite(delay)?Math.max(2,Math.min(30,delay)):3,expires:textField(r.expires_at)};
}
export async function beginChannelScan(s:AdminScope,c:ScanChannel,agent:string,region:'feishu'|'lark',key:string,live:()=>boolean):Promise<ScanSession> {
  const info=await requireInstall(s,c,agent);
  if(c==='wecom'&&!info.scan)throw new AuthError('missing');
  const path=base(s,c)+(c==='weixin'?'/logins':'/install/begin')+'?agent_id='+pathId(agent)+(c==='lark'?'&region='+region:'');
  checkLive(live);
  const r=object(await s.connection.request(path,'POST',s.workspace.slug,undefined,undefined,c==='wecom'?key:undefined));
  return {kind:c,id:pathId(c==='weixin'?r.id:r.session_id),agent,...scanPart(r,'pending')};
}
export async function pollChannelScan(s:AdminScope,session:ScanSession,code:string,live:()=>boolean):Promise<ScanSession> {
  const c=session.kind;
  const info=await readChannel(s,c);
  if(!info.agents.some(a=>a.id===session.agent&&a.editable))throw new AuthError('forbidden');
  const id=pathId(session.id);
  const path=base(s,c)+(c==='weixin'?'/logins/'+id+'/poll':'/install/'+id+(c==='lark'?'/status':''));
  checkLive(live);
  const r=object(await adminRequest(s,path,c==='weixin'?'POST':'GET',c==='weixin'?{verify_code:code}:undefined));
  if(c==='weixin'&&r.id!==id)throw new AuthError('protocol');
  const fields=scanPart(r,'pending');
  return {...session,...fields,url:fields.url||session.url,expires:fields.expires||session.expires};
}
export async function cancelChannelScan(s:AdminScope,session:ScanSession,live:()=>boolean) {
  if(session.kind!=='weixin')return;
  await requireInstall(s,'weixin',session.agent);checkLive(live);
  await adminRequest(s,base(s,'weixin')+'/logins/'+pathId(session.id),'DELETE');
}
export async function redeemChannelIdentity(s:AdminScope,c:Exclude<Channel,'weixin'>,token:string,live:()=>boolean) {
  await integrationRole(s);
  if(!token.trim())throw new AuthError('request');
  checkLive(live);const r=object(await adminRequest(s,'/api/'+c+'/binding/redeem','POST',{token:token.trim()}));
  // Redemption is account-wide and may legitimately return another workspace.
  return {inWorkspace:pathId(r.workspace_id)===s.workspace.id};
}
export async function dingTalkGroups(s:AdminScope,installation:string,inactive:boolean,offset=0) {
  if(!Number.isSafeInteger(offset)||offset<0)throw new AuthError('request');
  const path=base(s,'dingtalk')+'/groups?installation_id='+pathId(installation)+'&offset='+offset+'&limit=30'+(inactive?'&activity=inactive':'');
  const r=object(await adminRequest(s,path));
  const groups=rows(r.groups).filter(g=>rows(g.bots).some(b=>b.installation_id===installation)).map(g=>({id:requiredString(g.conversation_id),name:textField(g.conversation_title)}));
  const next=typeof r.next_offset==='number'&&r.next_offset>offset?r.next_offset:undefined;
  return {groups,available:r.group_discovery_supported===true,next};
}
export async function forgetDingTalkGroup(s:AdminScope,entry:ChannelInstallation,group:string,inactive:boolean,offset:number,live:()=>boolean) {
  const data=await readChannel(s,'dingtalk');
  if(!data.admin&&!data.agents.some(a=>a.id===entry.agent&&a.editable))throw new AuthError('forbidden');
  if(!data.installations.some(a=>a.id===entry.id&&a.agent===entry.agent) || !(await dingTalkGroups(s,entry.id,inactive,offset)).groups.some(g=>g.id===group))throw new AuthError('conflict');
  checkLive(live);await adminRequest(s,base(s,'dingtalk')+'/installations/'+pathId(entry.id)+'/groups/'+encodeURIComponent(group),'DELETE');
}
