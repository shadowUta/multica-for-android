import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeApi,type AttachmentUploadTransport,type PickedAttachment} from '../src/auth.ts';
import {approvePluginTools,changePlugin,configurePlugin,deletePluginPackage,installPlugin,pluginMcpTools,previewPlugin,publishedPackages,publishPluginZip,
  workspacePluginList} from '../src/workspacePlugins.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';
const active=()=>true;
function fixture(){
  const workspace={id:'w',slug:'demo',name:'Demo'},base='/api/workspaces/w/plugins';
  const state={role:'admin',digest:'digest-a',approved:false,toolHash:'hash-a',live:true};
  const item={id:'install',plugin_key:'sample',name:'Demo',version:'1',package_version_id:'version',updated_at:'t',enabled:true,config:{key:'must-never-project',status:'old'},
    configured_secrets:['key'],config_schema:[{key:'key',type:'secret',label:'Key'},{key:'status',type:'string',label:'Status'}],hooks:[{key:'tools',name:'Tools',transport:'mcp'}]};
  const packageItem=()=>({id:'pkg',plugin_key:'sample',name:'Demo',versions:[{id:'version',version:'1',digest:state.digest,size_bytes:80,installed:false}]});
  const writes:{path:string;method:string;body?:Record<string,unknown>}[]=[];
  const connection={request:async(path:string,method='GET',slug?:string,body?:Record<string,unknown>)=>{
    assert.equal(slug,'demo');if(method!=='GET')writes.push({path,method,body});
    if(path==='/api/workspaces/w/members')return [{workspace_id:'w',user_id:'user',role:state.role}];
    if(path===base+'/packages')return {packages:[packageItem()]};
    if(path===base+'/preview')return {version_id:'version',version:'1',digest:state.digest,scopes:['issues:read'],manifest:{name:'Demo',key:'sample',author:{name:'QA'}}};
    if(path===base)return method==='GET'?{plugins:[item]}:item;
    if(path===base+'/install/disable'){item.enabled=false;return item;}
    if(path===base+'/install/config')return item;
    if(path===base+'/install/mcp/tools/tools')return method==='GET'?{tools:[{name:'Read',approved:state.approved,schema_digest:state.toolHash}]}:item;
    if(method==='DELETE')return;
    throw Error(method+' '+path);
  },uploadPluginBundle:async()=>packageItem()} as unknown as WorkspaceConnection;
  return {s:{workspace,connection,userId:'user'},writes,state,item};
}
test('a member sees scopes and configured secret names but never secret values or package-management routes',async()=>{
  const f=fixture();f.state.role='member';
  const info=await workspacePluginList(f.s);assert.equal(info.admin,false);assert.deepEqual(info.items[0].config,{status:'old'});
  assert.ok(!JSON.stringify(info).includes('must-never-project'));await assert.rejects(publishedPackages(f.s),{kind:'forbidden'});
  await assert.rejects(changePlugin(f.s,info.items[0],'disable',active),{kind:'forbidden'});assert.equal(f.writes.length,0);
});
test('installation binds the precise reviewed version, digest and grant list; it repeats a read-only preview on confirmation',async()=>{
  const f=fixture();const before=await previewPlugin(f.s,'version',active);
  assert.equal(f.writes.length,1);assert.match(f.writes[0].path,/preview$/);
  f.state.digest='changed';await assert.rejects(installPlugin(f.s,before,active),{kind:'conflict'});
  f.state.digest='digest-a';await installPlugin(f.s,before,active);
  assert.deepEqual(f.writes.at(-1)?.body,{version_id:'version',granted_scopes:['issues:read']});
});
test('config edits send only intentional changes and MCP grant confirmation checks intervening schema changes',async()=>{
  const f=fixture();const [item]=(await workspacePluginList(f.s)).items;
  await configurePlugin(f.s,item,{status:'new'},active);assert.deepEqual(f.writes.at(-1)?.body,{values:{status:'new'}});
  await assert.rejects(configurePlugin(f.s,item,{unexpected:true},active),{kind:'request'});
  const tools=await pluginMcpTools(f.s,item,'tools');f.state.toolHash='different';
  await assert.rejects(approvePluginTools(f.s,item,'tools',tools,['Read'],active),{kind:'conflict'});
  f.state.toolHash='hash-a';await approvePluginTools(f.s,item,'tools',tools,[],active);assert.deepEqual(f.writes.at(-1)?.body,{tools:[]});
  await changePlugin(f.s,item,'disable',active);assert.equal(f.item.enabled,false);
});
test('publishing enforces 2 MiB and active scope, then package removal revalidates available versions',async()=>{
  const f=fixture(),file:PickedAttachment={id:'file',name:'sample.zip',mime:'application/zip',size:25};
  const signal=new AbortController().signal;
  await assert.rejects(publishPluginZip(f.s,{...file,size:2*1024*1024+1},active,signal),{kind:'request'});
  await assert.rejects(publishPluginZip(f.s,file,()=>false,signal),{kind:'sessionChange'});
  const pkg=await publishPluginZip(f.s,file,active,signal);f.state.digest='changed';
  await assert.rejects(deletePluginPackage(f.s,pkg,active),{kind:'conflict'});
});
test('native bundle transport is only handed the scoped package path, pinned workspace target, and bearer headers',async()=>{
  const workspace={id:'aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa',slug:'demo'},signal=new AbortController().signal;
  const file:PickedAttachment={id:'pick',name:'demo.zip',size:32,mime:'application/zip'};
  const uploads:Parameters<AttachmentUploadTransport>[]=[];
  const api=makeApi(async()=>{throw Error('unexpected JSON transport');},'test',undefined,async(...args)=>{uploads.push(args);return {status:201,body:{id:'p'}};});
  assert.deepEqual(await api.uploadPluginBundle('https://qa.invalid','synthetic',workspace,file,signal),{id:'p'});
  assert.equal(uploads[0][0],'https://qa.invalid/api/workspaces/'+workspace.id+'/plugins/packages');
  assert.deepEqual(uploads[0][1].target,{pluginWorkspaceId:workspace.id});assert.equal(uploads[0][1].headers['X-Workspace-Slug'],'demo');
  await assert.rejects(api.uploadPluginBundle('https://qa.invalid','synthetic',{...workspace,id:'bad/path'},file,signal),{kind:'request'});
  await assert.rejects(api.uploadPluginBundle('https://qa.invalid','synthetic',workspace,{...file,size:3*1024*1024},signal),{kind:'request'});
});
