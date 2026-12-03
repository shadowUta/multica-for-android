import {adminRequest,isAdmin,type AdminScope} from './administrationApi.ts';
import {AuthError,object} from './auth.ts';
import {readPreviewMember} from './workflowPreviews.ts';
import {assertWorkspace,pathId,requiredString,rows,textField} from './workspaces.ts';

export type AppScope='personal'|'team';
export const classNames={read:'读取',write:'写入',send:'发送',delete:'删除',share:'共享'};
export type ActionClass=keyof typeof classNames;
export const catalogModes={all:'全部应用',curated:'精选应用',custom:'自选应用'};
export type CatalogMode=keyof typeof catalogModes;
export const checkLive=(current:()=>boolean)=>{if (!current()) throw new AuthError('sessionChange');};
export async function integrationRole(s:AdminScope) {
  const {role}=await readPreviewMember(s.connection,s.workspace,s.userId);
  if (!['owner','admin','member'].includes(role)) throw new AuthError('forbidden');
  return role;
}
export function externalConsentUrl(value:unknown) {
  try {
    const url=new URL(requiredString(value));
    if (url.protocol==='https:' && !url.username && !url.password) return url.href;
  } catch { /* An invalid or non-browser address must not be opened. */ }
  throw new AuthError('redirect');
}
const params=(slug:string,kind?:AppScope)=>'?toolkit_slug='+encodeURIComponent(requiredString(slug))+(kind?'&scope='+kind:'');
function stringList(value:unknown) {
  if (!Array.isArray(value) || value.some(v=>typeof v!=='string')) throw new AuthError('protocol');
  return value as string[];
}
function account(row:Record<string,unknown>) {
  return {id:pathId(row.id),slug:requiredString(row.toolkit_slug),status:requiredString(row.status),at:textField(row.connected_at),
    blocked:row.actions_blocked===true};
}
function appAccess(row:Record<string,unknown>) {
  const kind=row.account_scope;
  if (kind!=='team' && kind!=='personal') throw new AuthError('protocol');
  return {slug:requiredString(row.toolkit_slug),kind:kind as AppScope,level:requiredString(row.level)};
}
export type AppAccount=ReturnType<typeof account>;
export async function appsOverview(s:AdminScope) {
  const [role,raw]=await Promise.all([integrationRole(s),adminRequest(s,'/api/apps')]);
  const row=object(raw);
  if (!Object.hasOwn(catalogModes,String(row.catalog_mode)) || typeof row.can_manage!=='boolean') throw new AuthError('protocol');
  return {admin:isAdmin(role)&&row.can_manage,mode:row.catalog_mode as CatalogMode,allowed:stringList(row.allowed_toolkits??[]),
    personal:rows(row.personal).map(account),team:rows(row.team).map(account),agentApps:rows(row.agent_apps).map(r=>({...appAccess(r),agent:pathId(r.agent_id)})),
    asks:rows(row.team_requests??[]).map(r=>({slug:requiredString(r.toolkit_slug),mine:stringList(r.asked_by??[]).includes(s.userId),
      count:stringList(r.requested_by??[]).length}))};
}
export async function appCatalog(s:AdminScope,all=false) {
  const raw=object(await adminRequest(s,'/api/apps/catalog'+(all?'?view=all':'')));
  return rows(raw.apps).map(row=>({slug:requiredString(row.slug),name:requiredString(row.name),category:textField(row.category),
    curated:row.curated===true,allowed:row.allowed!==false,key:row.connect_method==='key'}));
}
export async function saveCatalog(s:AdminScope,base:{mode:CatalogMode;allowed:string[]},mode:CatalogMode,allowed:string[],live:()=>boolean) {
  const info=await appsOverview(s);
  if(!info.admin) throw new AuthError('forbidden');
  if(info.mode!==base.mode || JSON.stringify([...info.allowed].sort())!==JSON.stringify([...base.allowed].sort())) throw new AuthError('conflict');
  if(!Object.hasOwn(catalogModes,mode)||allowed.length>500) throw new AuthError('request');
  checkLive(live);await adminRequest(s,'/api/apps/settings','PUT',{catalog_mode:mode,allowed_toolkits:mode==='custom'?[...new Set(allowed)]:[]});
}
export async function beginAppConsent(s:AdminScope,slug:string,kind:AppScope,live:()=>boolean) {
  const info=await appsOverview(s);
  if(kind==='team'&&!info.admin) throw new AuthError('forbidden');
  if(!(await appCatalog(s)).some(a=>a.allowed&&a.slug===slug)) throw new AuthError('forbidden');
  checkLive(live);
  const raw=object(await adminRequest(s,'/api/apps/'+kind+'/connect','POST',{toolkit_slug:slug}));
  return externalConsentUrl(raw.redirect_url);
}
export async function requestTeamAccount(s:AdminScope,slug:string,withdraw:boolean,live:()=>boolean) {
  const info=await appsOverview(s);
  if(withdraw && !info.admin && !info.asks.some(r=>r.slug===slug&&r.mine)) throw new AuthError('forbidden');
  checkLive(live);
  await adminRequest(s,'/api/apps/team/requests'+(withdraw?params(slug):''),withdraw?'DELETE':'POST',withdraw?undefined:{toolkit_slug:slug});
}
export async function accountImpact(s:AdminScope,kind:AppScope,base:AppAccount) {
  const info=await appsOverview(s);
  if((kind==='team'&&!info.admin)||!info[kind].some(a=>a.id===base.id&&a.slug===base.slug)) throw new AuthError('forbidden');
  const path=kind==='team'?'/api/apps/team/impact'+params(base.slug):'/api/integrations/composio/connections/'+pathId(base.id)+'/impact';
  const raw=object(await adminRequest(s,path));
  return {agents:rows(raw.agents).map(r=>({id:pathId(r.id),name:requiredString(r.name),running:r.running===true})),
    tasks:Number(raw.active_tasks??0),autopilots:Number(raw.active_autopilots??0),pending:Number(raw.pending_requests??0)};
}
export async function disconnectAppAccount(s:AdminScope,kind:AppScope,base:AppAccount,impact:Awaited<ReturnType<typeof accountImpact>>,live:()=>boolean) {
  if(JSON.stringify(await accountImpact(s,kind,base))!==JSON.stringify(impact)) throw new AuthError('conflict');
  checkLive(live);
  await adminRequest(s,(kind==='team'?'/api/apps/team/connections/':'/api/integrations/composio/connections/')+pathId(base.id),'DELETE');
}
function actionClass(v:unknown) {
  if (!Object.hasOwn(classNames,String(v))) throw new AuthError('protocol');
  return v as ActionClass;
}
export async function appRules(s:AdminScope,slug:string,kind:AppScope) {
  return rows(object(await adminRequest(s,'/api/apps/rules'+params(slug,kind))).rules).map(r=>({
    type:actionClass(r.action_class),policy:requiredString(r.policy),default:requiredString(r.default_policy),custom:r.custom===true}));
}
export async function saveAppRule(s:AdminScope,slug:string,kind:AppScope,base:Awaited<ReturnType<typeof appRules>>,type:ActionClass,policy:'allow'|'block'|'',live:()=>boolean) {
  const role=await integrationRole(s);
  if(kind==='team'&&!isAdmin(role)) throw new AuthError('forbidden');
  const rules=await appRules(s,slug,kind);
  if(JSON.stringify(rules)!==JSON.stringify(base)) throw new AuthError('conflict');
  const other=rules.filter(r=>r.custom&&r.type!==type).map(r=>({action_class:r.type,policy:r.policy}));
  if(!rules.some(r=>r.type===type)) throw new AuthError('request');
  if(policy) other.push({action_class:type,policy});
  checkLive(live);await adminRequest(s,'/api/apps/rules'+params(slug,kind),'PUT',{rules:other});
}
export async function appActivity(s:AdminScope,slug:string,kind:AppScope) {
  if(kind==='team'&&!isAdmin(await integrationRole(s))) throw new AuthError('forbidden');
  return rows(object(await adminRequest(s,'/api/apps/activity'+params(slug,kind))).calls).map(r=>({
    id:pathId(r.id),tool:requiredString(r.tool_slug),type:actionClass(r.action_class),outcome:requiredString(r.outcome),at:requiredString(r.created_at)}));
}
export async function appTools(s:AdminScope,slug:string) {
  return rows(object(await adminRequest(s,'/api/apps/tools'+params(slug))).tools).map(r=>({id:requiredString(r.slug),name:requiredString(r.name),
    description:textField(r.description),type:actionClass(r.class),auto:actionClass(r.auto_class),overridden:r.overridden===true}));
}
export async function classifyTool(s:AdminScope,slug:string,base:Awaited<ReturnType<typeof appTools>>[number],type:ActionClass|'',live:()=>boolean) {
  if(!isAdmin(await integrationRole(s))) throw new AuthError('forbidden');
  const fresh=(await appTools(s,slug)).find(r=>r.id===base.id);
  if(!fresh || fresh.type!==base.type || fresh.overridden!==base.overridden) throw new AuthError('conflict');
  checkLive(live);await adminRequest(s,'/api/apps/tools/class','PUT',{toolkit_slug:slug,tool_slug:base.id,action_class:type});
}
export async function appRequests(s:AdminScope,before='') {
  const data=object(await adminRequest(s,'/api/app-requests'+(before?'?before='+encodeURIComponent(before):'')));
  const items=rows(data.requests).map(r=>{
    const maySee=r.redacted===false;
    return {id:pathId(r.id),slug:requiredString(r.toolkit_slug),scope:requiredString(r.account_scope),tool:textField(r.tool_slug),kind:requiredString(r.kind),
      status:requiredString(r.status),summary:textField(r.summary),at:requiredString(r.created_at),expires:textField(r.expires_at),
      canDecide:r.status==='pending'&&(r.can_decide===true || r.can_decide===undefined&&r.approver_user_id===s.userId),
      args:maySee && r.arguments ? object(r.arguments) : undefined,adds:r.adds_app===true};
  });
  return {items,next:textField(data.next_before)};
}
export type AppRequest=Awaited<ReturnType<typeof appRequests>>['items'][number];
export async function decideAppRequest(s:AdminScope,base:AppRequest,decision:'approve'|'reject',details:Record<string,unknown>|string|undefined,live:()=>boolean) {
  await integrationRole(s);
  const fresh=(await appRequests(s)).items.find(r=>r.id===base.id);
  if(!fresh?.canDecide) throw new AuthError('forbidden');
  if(JSON.stringify(base)!==JSON.stringify(fresh)) throw new AuthError('conflict');
  checkLive(live);
  const response=object(await adminRequest(s,'/api/app-requests/'+pathId(base.id)+'/'+decision,'POST',
    decision==='approve' && details && typeof details==='object'?{arguments:details}:decision==='reject'&&typeof details==='string'?{reason:details}:{}));
  if(response.id!==base.id || response.status==='pending') throw new AuthError('protocol');
  return requiredString(response.status);
}
export async function agentsForApps(s:AdminScope) {
  const [role,raw]=await Promise.all([integrationRole(s),adminRequest(s,'/api/agents')]);
  return rows(raw).flatMap(r=>{
    if(!r.workspace_id||r.archived_at) return [];
    assertWorkspace(r,s.workspace);
    return [{id:pathId(r.id),name:requiredString(r.name),editable:isAdmin(role)||r.owner_id===s.userId}];
  });
}
export async function agentAppAccess(s:AdminScope,id:string) {
  return rows(object(await adminRequest(s,'/api/agents/'+pathId(id)+'/apps')).apps).map(r=>{
    if(r.agent_id!==id) throw new AuthError('protocol');
    return appAccess(r);
  });
}
export async function setAgentApp(s:AdminScope,id:string,slug:string,base:Awaited<ReturnType<typeof agentAppAccess>>,
  kind:AppScope,level:'read'|'write'|'',live:()=>boolean) {
  const [agents,overview,apps]=await Promise.all([agentsForApps(s),appsOverview(s),agentAppAccess(s,id)]);
  if(!agents.some(a=>a.id===id&&a.editable)) throw new AuthError('forbidden');
  if(JSON.stringify(apps)!==JSON.stringify(base)) throw new AuthError('conflict');
  const existing=apps.find(a=>a.slug===slug);
  if((level&&kind==='team'||existing?.kind==='team')&&!overview.admin) throw new AuthError('forbidden');
  const next=apps.filter(a=>a.slug!==slug);
  if(level) next.push({slug,kind,level});
  checkLive(live);await adminRequest(s,'/api/agents/'+pathId(id)+'/apps','PUT',
    {apps:next.map(a=>({toolkit_slug:a.slug,account_scope:a.kind,level:a.level}))});
}
