import {adminRequest,isAdmin,workspaceRoute,type AdminScope} from './administrationApi.ts';
import {AuthError,object,type PickedAttachment} from './auth.ts';
import {checkLive,integrationRole} from './connectedApps.ts';
import {pathId,requiredString,rows,textField} from './workspaces.ts';
const route=(s:AdminScope)=>workspaceRoute(s)+'/plugins';
const strings=(value:unknown)=>{if(!Array.isArray(value)||value.some(v=>typeof v!=='string'))throw new AuthError('protocol');return value as string[];};
const admin=async(s:AdminScope)=>{if(!isAdmin(await integrationRole(s)))throw new AuthError('forbidden');};
function schema(value:unknown) {
  return rows(value??[]).map(f=>({key:requiredString(f.key),type:requiredString(f.type),label:textField(f.label)||requiredString(f.key),
    required:f.required===true,options:strings(f.options??[]),description:textField(f.description),multiline:f.multiline===true}));
}
function installation(row:Record<string,unknown>) {
  if(typeof row.enabled!=='boolean')throw new AuthError('protocol');
  const fields=schema(row.config_schema),raw=object(row.config??{});
  const config=Object.fromEntries(fields.filter(f=>f.type!=='secret'&&Object.hasOwn(raw,f.key)).map(f=>[f.key,raw[f.key]]));
  return {id:pathId(row.id),key:requiredString(row.plugin_key),name:requiredString(row.name),version:requiredString(row.version),
    versionId:pathId(row.package_version_id),enabled:row.enabled,updated:requiredString(row.updated_at),description:textField(row.description),
    scopes:strings(row.granted_scopes??[]),fields,config,secrets:strings(row.configured_secrets??[]),
    hooks:rows(row.hooks??[]).map(h=>({key:requiredString(h.key),name:textField(h.name)||requiredString(h.key),transport:textField(h.transport)})),
    surfaces:rows(row.surfaces??[]).map(e=>textField(e.name)||textField(e.key)),
    resources:rows(row.resources??[]).map(e=>textField(e.key))};
}
function pkg(row:Record<string,unknown>) {
  return {id:pathId(row.id),key:requiredString(row.plugin_key),name:requiredString(row.name),versions:rows(row.versions).map(v=>({
    id:pathId(v.id),version:requiredString(v.version),digest:requiredString(v.digest),bytes:Number(v.size_bytes),at:textField(v.published_at),installed:v.installed===true}))};
}
export type WorkspacePlugin=ReturnType<typeof installation>;
export type PluginPackage=ReturnType<typeof pkg>;
export async function pluginsAvailable(s:AdminScope) {
  const flags=object(object(await adminRequest(s,'/api/config')).feature_flags??{});
  return flags.plugins_v1===true;
}
export async function workspacePluginList(s:AdminScope) {
  const role=await integrationRole(s);
  const raw=object(await adminRequest(s,route(s)));
  return {admin:isAdmin(role),items:rows(raw.plugins).map(installation)};
}
export async function publishedPackages(s:AdminScope) {
  await admin(s);return rows(object(await adminRequest(s,route(s)+'/packages')).packages).map(pkg);
}
export async function publishPluginZip(s:AdminScope,file:PickedAttachment,live:()=>boolean,signal:AbortSignal) {
  await admin(s);
  if(!s.connection.uploadPluginBundle||file.size<=0||file.size>2*1024*1024)throw new AuthError('request');
  checkLive(live);return pkg(object(await s.connection.uploadPluginBundle(s.workspace,file,signal)));
}
export async function publishLocalPlugin(s:AdminScope,name:string,live:()=>boolean) {
  await admin(s);
  if(!name.trim()||name.includes('/')||name.includes('\\')||['.','..'].includes(name.trim()))throw new AuthError('request');
  checkLive(live);return pkg(object(await adminRequest(s,route(s)+'/packages/local','POST',{name:name.trim()})));
}
export async function deletePluginPackage(s:AdminScope,base:PluginPackage,live:()=>boolean) {
  const fresh=(await publishedPackages(s)).find(p=>p.id===base.id);
  if(!fresh||JSON.stringify(fresh)!==JSON.stringify(base)||fresh.versions.some(v=>v.installed))throw new AuthError('conflict');
  checkLive(live);await adminRequest(s,route(s)+'/packages/'+pathId(base.id),'DELETE');
}
export async function previewPlugin(s:AdminScope,versionId:string,live:()=>boolean) {
  const found=(await publishedPackages(s)).flatMap(p=>p.versions.map(v=>({pkg:p,version:v}))).find(v=>v.version.id===versionId);
  if(!found)throw new AuthError('missing');
  checkLive(live);
  const raw=object(await adminRequest(s,route(s)+'/preview','POST',{version_id:versionId}));
  const manifest=object(raw.manifest);
  if(raw.version_id!==versionId || found.pkg.key!==manifest.key || raw.digest!==found.version.digest || raw.version!==found.version.version)throw new AuthError('protocol');
  return {id:versionId,key:found.pkg.key,name:requiredString(manifest.name),version:found.version.version,digest:found.version.digest,
    author:textField(object(manifest.author??{}).name),description:textField(manifest.description),
    scopes:strings(raw.scopes??[]),added:strings(raw.added_scopes??[]),installed:raw.installed===true,old:textField(raw.installed_version),fields:schema(raw.config_schema)};
}
export type PluginConsent=Awaited<ReturnType<typeof previewPlugin>>;
export async function installPlugin(s:AdminScope,base:PluginConsent,live:()=>boolean) {
  const fresh=await previewPlugin(s,base.id,live);
  if(JSON.stringify(fresh)!==JSON.stringify(base))throw new AuthError('conflict');
  checkLive(live);const item=installation(object(await adminRequest(s,route(s),'POST',{version_id:base.id,granted_scopes:base.scopes})));
  if(item.versionId!==base.id||item.key!==base.key)throw new AuthError('protocol');
  return item;
}
async function checked(s:AdminScope,base:WorkspacePlugin) {
  const fresh=await workspacePluginList(s);
  if(!fresh.admin)throw new AuthError('forbidden');
  const item=fresh.items.find(i=>i.id===base.id);
  if(!item||item.versionId!==base.versionId||item.updated!==base.updated||item.enabled!==base.enabled||
    JSON.stringify(item.config)!==JSON.stringify(base.config)||JSON.stringify(item.secrets)!==JSON.stringify(base.secrets))throw new AuthError('conflict');
  return route(s)+'/'+pathId(base.id);
}
export async function changePlugin(s:AdminScope,base:WorkspacePlugin,op:'enable'|'disable'|'uninstall',live:()=>boolean) {
  const path=await checked(s,base);checkLive(live);
  if(op==='uninstall'){await adminRequest(s,path,'DELETE');return;}
  const data=installation(object(await adminRequest(s,path+'/'+op,'POST')));
  if(data.id!==base.id||data.enabled!==(op==='enable'))throw new AuthError('protocol');
}
export async function configurePlugin(s:AdminScope,base:WorkspacePlugin,values:Record<string,unknown>,live:()=>boolean) {
  const path=await checked(s,base);
  for(const [key,value] of Object.entries(values)){
    const f=base.fields.find(o=>o.key===key);
    if(!f || (f.type==='number' ? typeof value!=='number'||!Number.isFinite(value) :
      f.type==='bool' ? typeof value!=='boolean' : typeof value!=='string'||f.type==='enum'&&!f.options.includes(value)))throw new AuthError('request');
  }
  checkLive(live);const item=installation(object(await adminRequest(s,path+'/config','PUT',{values})));
  if(item.id!==base.id)throw new AuthError('protocol');
}
export async function pluginMcpTools(s:AdminScope,base:WorkspacePlugin,hook:string) {
  const path=await checked(s,base);
  if(!base.hooks.some(h=>h.key===hook&&h.transport==='mcp'))throw new AuthError('missing');
  const raw=object(await adminRequest(s,path+'/mcp/'+encodeURIComponent(hook)+'/tools'));
  return rows(raw.tools).map(t=>({name:requiredString(t.name),description:textField(t.description),digest:requiredString(t.schema_digest),
    approved:t.approved===true,drifted:t.drifted===true}));
}
export async function approvePluginTools(s:AdminScope,base:WorkspacePlugin,hook:string,seen:Awaited<ReturnType<typeof pluginMcpTools>>,names:string[],live:()=>boolean) {
  const fresh=await pluginMcpTools(s,base,hook);
  if(JSON.stringify(fresh)!==JSON.stringify(seen)||names.some(n=>!fresh.some(t=>t.name===n)))throw new AuthError('conflict');
  checkLive(live);
  const response=installation(object(await adminRequest(s,route(s)+'/'+pathId(base.id)+'/mcp/'+encodeURIComponent(hook)+'/tools','PUT',{tools:[...new Set(names)]})));
  if(response.id!==base.id)throw new AuthError('protocol');
}
export async function pluginActivity(s:AdminScope,base:WorkspacePlugin) {
  const path=await checked(s,base);
  return rows(object(await adminRequest(s,path+'/invocations')).invocations).map(row=>({id:pathId(row.id),hook:requiredString(row.hook_key),
    status:requiredString(row.status),trigger:textField(row.trigger),at:requiredString(row.created_at)}));
}
export async function pluginCredentials(s:AdminScope,base:WorkspacePlugin,revoke:boolean,live:()=>boolean) {
  const path=await checked(s,base);checkLive(live);
  const result=await adminRequest(s,path+'/token',revoke?'DELETE':'POST');
  if(!revoke){const r=object(result);return {token:requiredString(r.token),secret:requiredString(r.signing_secret)};}
}
