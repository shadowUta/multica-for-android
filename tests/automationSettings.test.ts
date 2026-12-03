import {test} from 'node:test';
import assert from 'node:assert/strict';
import {automationSettings,changeCollaborator,editTrigger,historyDetail,saveTrigger,saveWakeupDefault,webhookAddress} from '../src/automationSettingsApi.ts';
import type {AdminScope} from '../src/administrationApi.ts';
const ws={id:'w',slug:'wa',name:'w'},raw={id:'a',title:'Rule',workspace_id:'w',can_write:true,can_manage_access:false,updated_at:'1'};
const t={id:'t',autopilot_id:'a',kind:'webhook',label:'Hook',enabled:true,updated_at:'1',webhook_token:'private_test_token',webhook_path:'/api/webhooks/autopilots/private_test_token',
  provider:'github',has_signing_secret:false,event_filters:[{event:'issues',actions:['opened'],conditions:[{path:'issue.number',op:'equals',value:2}]}]};
function mock(handle:(p:string,m:string,b?:object)=>unknown):AdminScope {
  return {userId:'u',workspace:ws,connection:{request:async(p,m,slug,b)=>{assert.equal(slug,'wa');return handle(p,m ?? 'GET',b);}} as AdminScope['connection']};
}
test('catalog omits webhook credentials; revealing an endpoint and rotating secret both recheck live privilege and trigger identity',async()=>{
  let writable=true,stamp='1',writes=0;
  const s=mock((_,m)=>{if(m!=='GET')writes++;return {autopilot:{...raw,can_write:writable},triggers:[{...t,updated_at:stamp}]};});
  const rule=await automationSettings(s,'a');assert.ok(!JSON.stringify(rule).includes(t.webhook_token));
  assert.equal(await webhookAddress(s,'a','t','https://local.test'),'https://local.test'+t.webhook_path);
  await assert.rejects(changeCollaborator(s,rule,'person',true,()=>true),{kind:'forbidden'});
  stamp='2';await assert.rejects(editTrigger(s,'a',rule.triggers[0],'rotate',()=>true),{kind:'conflict'});
  writable=false;await assert.rejects(webhookAddress(s,'a','t','https://local.test'),{kind:'forbidden'});
  await assert.rejects(editTrigger(s,'a',rule.triggers[0],'secret',()=>true,'test signing value'),{kind:'forbidden'});assert.equal(writes,0);
});
test('schedule preview must complete before any mutation; legacy API trigger is not offered as a creatable resource',async()=>{
  let posts=0;
  const s=mock((p,m)=>{if(m==='POST')posts++;if(p.includes('cron-preview'))return {next_runs:null};return {autopilot:raw,triggers:[t]};});
  const d={kind:'schedule',cron:'0 8 * * *',zone:'UTC',provider:'generic',filters:[],label:'Schedule'};
  await assert.rejects(saveTrigger(s,'a',d,undefined,()=>true),{kind:'protocol'});
  await assert.rejects(saveTrigger(s,'a',{...d,kind:'api'},undefined,()=>true),{kind:'request'});assert.equal(posts,0);
});
test('private receipt content and raw event payload are omitted from history and mismatched parents cannot be shown',async()=>{
  let parent='a';
  const s=mock(()=>({id:'d',autopilot_id:parent,workspace_id:'w',status:'succeeded',signature_status:'valid',raw_body:'private payload',selected_headers:{Token:'sensitive'}}));
  const result=await historyDetail(s,'a','deliveries','d');assert.equal(result.signature,'valid');assert.ok(!JSON.stringify(result).includes('private payload'));
  parent='other';await assert.rejects(historyDetail(s,'a','deliveries','d'),{kind:'protocol'});
});
test('only admins can change workspace wakeup defaults and concurrent changes require a fresh decision',async()=>{
  let role='member',text='original',n=0;
  const s=mock((p,m)=>{if(m==='PUT')n++;if(p.endsWith('/members'))return [{id:'m',user_id:'u',workspace_id:'w',role}];return [{rule:'child_done',enabled:true,instruction:text,builtin_instruction:'builtin',customized:1}];});
  const current={key:'child_done',enabled:true,text,builtin:'builtin',customized:1};
  await assert.rejects(saveWakeupDefault(s,current,false,'new',()=>true),{kind:'forbidden'});
  role='owner';text='concurrent';await assert.rejects(saveWakeupDefault(s,current,false,'new',()=>true),{kind:'conflict'});assert.equal(n,0);
});
