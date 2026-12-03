import assert from 'node:assert/strict';
import {test} from 'node:test';
import {beginChannelScan,disconnectChannel,pollChannelScan,readChannel,registerChannel,redeemChannelIdentity} from '../src/messagingChannels.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';

const active=()=>true;
function fixture(){
  const state={admin:true,supported:true,other:false},writes:{path:string;method:string;body?:object;key?:string}[]=[];
  const row={id:'bot',workspace_id:'w',agent_id:'agent',team_id:'Team',status:'active'};
  const connection={request:async(path:string,method='GET',slug?:string,body?:object,_?:unknown,key?:string)=>{
    assert.equal(slug,'demo');if(method!=='GET')writes.push({path,method,body,key});
    if(path.endsWith('/members'))return [{user_id:'user',workspace_id:'w',role:state.admin?'admin':'member'}];
    if(path==='/api/agents')return [{id:'agent',workspace_id:'w',name:'Bot',owner_id:state.other?'other':'user'}];
    if(path.endsWith('/installations'))return {configured:true,install_supported:state.supported,scan_install_supported:true,installations:[row]};
    if(path.includes('/install/byo?')||path.includes('/telegram/install?'))return row;
    if(path.includes('/install/begin?'))return {session_id:'scan',status:'pending',qr_code_url:'https://scan.example.test/start'};
    if(path.endsWith('/install/scan/status'))return {status:'success',installation_id:'bot'};
    if(path.endsWith('/binding/redeem'))return {workspace_id:'w'};
    if(method==='DELETE')return;
    throw Error(method+' '+path);
  }} as unknown as WorkspaceConnection;
  return {s:{workspace:{id:'w',slug:'demo',name:'Demo'},connection,userId:'user'},state,writes,row};
}
test('channel permissions distinguish an owned agent from a workspace-admin-only installation',async()=>{
  const f=fixture();f.state.admin=false;
  assert.equal((await readChannel(f.s,'slack')).agents[0].editable,false);
  assert.equal((await readChannel(f.s,'dingtalk')).agents[0].editable,true);
  await assert.rejects(registerChannel(f.s,'slack','agent',{bot_token:'bot',app_token:'app'},active),{kind:'forbidden'});
  await registerChannel(f.s,'dingtalk','agent',{client_id:'id',client_secret:'synthetic',other:'omitted'},active);
  assert.deepEqual(f.writes[0].body,{client_id:'id',client_secret:'synthetic'});
  const entry=(await readChannel(f.s,'dingtalk')).installations[0];f.state.other=true;
  await assert.rejects(disconnectChannel(f.s,'dingtalk',entry,active),{kind:'forbidden'});
});
test('device authorization ties begin and poll to the chosen workspace, channel and agent; WeCom carries an idempotency key',async()=>{
  const f=fixture();const scan=await beginChannelScan(f.s,'lark','agent','lark','key',active);
  assert.match(f.writes[0].path,/agent_id=agent&region=lark$/);assert.equal(f.writes[0].key,undefined);
  assert.equal((await pollChannelScan(f.s,scan,'',active)).status,'success');
  await beginChannelScan(f.s,'wecom','agent','feishu','one-operation',active);
  assert.equal(f.writes.at(-1)?.key,'one-operation');f.state.supported=false;
  await assert.rejects(beginChannelScan(f.s,'weixin','agent','feishu','key',active),{kind:'missing'});
  await assert.rejects(redeemChannelIdentity(f.s,'telegram','synthetic',()=>false),{kind:'sessionChange'});
  assert.deepEqual(await redeemChannelIdentity(f.s,'telegram','synthetic',active),{inWorkspace:true});
});
