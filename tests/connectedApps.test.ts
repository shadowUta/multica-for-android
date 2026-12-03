import assert from 'node:assert/strict';
import {test} from 'node:test';
import {accountImpact,agentAppAccess,appCatalog,appRequests,appRules,appTools,appsOverview,beginAppConsent,classifyTool,decideAppRequest,
  disconnectAppAccount,externalConsentUrl,saveAppRule,saveCatalog,setAgentApp} from '../src/connectedApps.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const active=()=>true;
function fixture() {
  const workspace={id:'space',slug:'demo',name:'Demo'};
  const state={admin:true,mode:'all',allowed:[] as string[],redirect:'https://consent.example.test/auth',impact:1,approved:false,redacted:false};
  const rules=[{action_class:'read',policy:'allow',default_policy:'allow',custom:false},{action_class:'delete',policy:'block',default_policy:'allow',custom:true}];
  const apps=[{agent_id:'agent',toolkit_slug:'other',account_scope:'team',level:'read'}];
  const writes:{path:string;method:string;body?:Record<string,unknown>}[]=[];
  const connection={request:async(path:string,method='GET',slug?:string,body?:Record<string,unknown>)=>{
    assert.equal(slug,'demo');if(method!=='GET')writes.push({path,method,body});
    if(path==='/api/workspaces/space/members')return [{workspace_id:'space',user_id:'user',role:state.admin?'admin':'member'}];
    if(path==='/api/apps')return {can_manage:state.admin,catalog_mode:state.mode,allowed_toolkits:state.allowed,agent_apps:apps,
      team:[],personal:[{id:'account',toolkit_slug:'notes',status:'active',connected_at:'t'}]};
    if(path.startsWith('/api/apps/catalog'))return {apps:[{slug:'notes',name:'Notes',allowed:true,curated:true}]};
    if(path.endsWith('/connect'))return {redirect_url:state.redirect};
    if(path.endsWith('/impact'))return {agents:new Array(state.impact).fill(null).map((_,n)=>({id:'agent'+n,name:'Synthetic'}))};
    if(path==='/api/integrations/composio/connections/account')return;
    if(path==='/api/apps/settings')return body;
    if(path.startsWith('/api/apps/rules'))return {rules};
    if(path.startsWith('/api/apps/tools?'))return {tools:[{slug:'GET_NOTE',name:'Note',class:'read',auto_class:'read'}]};
    if(path==='/api/apps/tools/class')return;
    if(path==='/api/agents')return [{workspace_id:'space',id:'agent',name:'Helper',owner_id:'user'}];
    if(path==='/api/agents/agent/apps')return {apps};
    if(path==='/api/app-requests')return {requests:[{id:'req',status:state.approved?'approved':'pending',account_scope:'personal',kind:'action',
      toolkit_slug:'notes',tool_slug:'GET_NOTE',summary:'Read a note',approver_user_id:'user',redacted:state.redacted,
      can_decide:!state.redacted,arguments:{id:'test'},created_at:'today'}]};
    if(path==='/api/app-requests/req/approve'){state.approved=true;return {id:'req',status:'approved'};}
    throw Error(method+' '+path);
  }} as unknown as WorkspaceConnection;
  return {s:{workspace,connection,userId:'user'},state,rules,apps,writes};
}
test('OAuth uses an authorized catalog entry, separate account routes and only HTTPS system-browser URLs',async()=>{
  const f=fixture();assert.equal((await appCatalog(f.s))[0].name,'Notes');
  assert.equal(await beginAppConsent(f.s,'notes','team',active),f.state.redirect);
  assert.deepEqual(f.writes[0].body,{toolkit_slug:'notes'});
  f.state.admin=false;await assert.rejects(beginAppConsent(f.s,'notes','team',active),{kind:'forbidden'});
  await assert.rejects(beginAppConsent(f.s,'disabled','personal',active),{kind:'forbidden'});
  assert.equal(await beginAppConsent(f.s,'notes','personal',active),f.state.redirect);
  for(const value of ['intent://external','http://plain.test','https://user:pass@example.test'])assert.throws(()=>externalConsentUrl(value),{kind:'redirect'});
});
test('catalog, tool classes and rules recheck authority; changing one personal rule preserves the others',async()=>{
  const f=fixture();const overview=await appsOverview(f.s);
  await saveCatalog(f.s,overview,'custom',['notes'],active);assert.deepEqual(f.writes.at(-1)?.body,{catalog_mode:'custom',allowed_toolkits:['notes']});
  f.state.mode='curated';await assert.rejects(saveCatalog(f.s,overview,'all',[],active),{kind:'conflict'});
  const tool=(await appTools(f.s,'notes'))[0];await classifyTool(f.s,'notes',tool,'write',active);
  f.state.admin=false;await assert.rejects(classifyTool(f.s,'notes',tool,'send',active),{kind:'forbidden'});
  const rules=await appRules(f.s,'notes','personal');
  await assert.rejects(saveAppRule(f.s,'notes','team',rules,'read','block',active),{kind:'forbidden'});
  await saveAppRule(f.s,'notes','personal',rules,'read','block',active);
  assert.deepEqual(f.writes.at(-1)?.body,{rules:[{action_class:'delete',policy:'block'},{action_class:'read',policy:'block'}]});
});
test('disconnect verifies a caller-owned connection and its current impact',async()=>{
  const f=fixture();const account=(await appsOverview(f.s)).personal[0];const reviewed=await accountImpact(f.s,'personal',account);
  f.state.impact=2;await assert.rejects(disconnectAppAccount(f.s,'personal',account,reviewed,active),{kind:'conflict'});
  await assert.rejects(accountImpact(f.s,'personal',{...account,id:'someone-else'}),{kind:'forbidden'});
  f.state.impact=1;await disconnectAppAccount(f.s,'personal',account,reviewed,active);assert.equal(f.writes.length,1);
});
test('decisions redact hidden arguments, require current approval rights and never repeat completed actions',async()=>{
  const f=fixture();const [pending]=(await appRequests(f.s)).items;
  f.state.redacted=true;assert.equal((await appRequests(f.s)).items[0].args,undefined);
  await assert.rejects(decideAppRequest(f.s,pending,'approve',undefined,active),{kind:'forbidden'});
  f.state.redacted=false;await assert.rejects(decideAppRequest(f.s,pending,'approve',undefined,()=>false),{kind:'sessionChange'});
  await decideAppRequest(f.s,pending,'approve',{id:'updated'},active);assert.deepEqual(f.writes.at(-1)?.body,{arguments:{id:'updated'}});
  await assert.rejects(decideAppRequest(f.s,pending,'approve',undefined,active),{kind:'forbidden'});assert.equal(f.writes.length,1);
});
test('changing one agent app preserves other grants and requires administration to change the team account',async()=>{
  const f=fixture();f.state.admin=false;const current=await agentAppAccess(f.s,'agent');
  await setAgentApp(f.s,'agent','notes',current,'personal','write',active);
  assert.deepEqual(f.writes.at(-1)?.body,{apps:[{toolkit_slug:'other',account_scope:'team',level:'read'},{toolkit_slug:'notes',account_scope:'personal',level:'write'}]});
  await assert.rejects(setAgentApp(f.s,'agent','other',current,'personal','read',active),{kind:'forbidden'});
  f.apps[0].level='write';await assert.rejects(setAgentApp(f.s,'agent','notes',current,'personal','read',active),{kind:'conflict'});
});
