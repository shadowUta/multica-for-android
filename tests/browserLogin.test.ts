import assert from 'node:assert/strict';
import {test} from 'node:test';
import {makeApi,type Transport} from '../src/auth.ts';
import {PreviewSession} from '../src/session.ts';
const origin='https://api.qa.example';
const web='https://login.qa.example';
const me={id:'qa',name:'QA',email:'qa@example.test'};
function fixture(){
  const requests:{url:string;auth?:string}[]=[];
  let value=JSON.stringify({origin});
  const data=new Map<string,[number,unknown]>([[origin+'/api/config',[200,{}]],[origin+'/api/me',[200,me]]]);
  const transport:Transport=async(url,init)=>{
    requests.push({url,auth:init.headers.Authorization});
    const [status,row]=data.get(url)??[404,{}];return new Response(JSON.stringify(row),{status});
  };
  const api=makeApi(transport,'test');
  const session=new PreviewSession(api,{read:async()=>value,write:async v=>{value=v;}});
  return {requests,api,session,data,stored:()=>JSON.parse(value)};
}
test('split deployment requires matching frontend metadata; configuration reads never carry a bearer',async()=>{
  const {api,requests,data}=fixture();const pair={daemon_server_url:origin,daemon_app_url:web};
  data.set(origin+'/api/config',[200,pair]);
  await assert.rejects(api.browserLoginSite(origin),/browserSite/);
  data.set(web+'/api/config',[200,{...pair,daemon_server_url:'https://elsewhere.example'}]);
  await assert.rejects(api.browserLoginSite(origin),/browserSite/);
  data.set(web+'/api/config',[200,pair]);assert.equal(await api.browserLoginSite(origin),web);
  data.set(origin+'/api/config',[200,{...pair,daemon_app_url:'https://multica.ai'}]);
  await assert.rejects(api.browserLoginSite(origin),/browserSite/);
  assert.equal(await api.browserLoginSite('https://api.multica.ai'),'https://multica.ai');
  assert.ok(requests.every(r=>r.auth===undefined));
});
test('normal control flow verifies identity on the original service before persisting a session',async()=>{
  const {session,data,stored,requests}=fixture();await session.restore();
  const pair={daemon_server_url:origin,daemon_app_url:web};data.set(origin+'/api/config',[200,pair]);data.set(web+'/api/config',[200,pair]);
  assert.equal(await session.browserLogin(async(site)=>{assert.equal(site,web);assert.deepEqual(stored(),{origin});return 'synthetic-auth';},new AbortController().signal),true);
  assert.deepEqual(requests.filter(r=>r.auth),[{url:origin+'/api/me',auth:'Bearer synthetic-auth'}]);
  assert.equal(session.snapshot().phase,'account');assert.equal(stored().userId,me.id);
});
test('a rejected credential, cancelled browser, or cancelled identity check cannot replace login state',async()=>{
  const {session,data,stored,requests}=fixture();await session.restore();data.set(origin+'/api/me',[401,{}]);
  assert.equal(await session.browserLogin(async()=> 'rejected-test-value',new AbortController().signal),false);
  assert.equal(session.snapshot().phase,'login');assert.deepEqual(stored(),{origin});
  const control=new AbortController();await session.browserLogin(async()=>{control.abort();return 'unused-test';},control.signal);
  assert.equal(requests.filter(r=>r.auth).length,1);
  let saved=JSON.stringify({origin}),finish!:(value:Response)=>void;
  const active=new AbortController();
  const delayed=new PreviewSession(makeApi(async url=>url.endsWith('/api/config')?new Response('{}'):
    new Promise(resolve=>{finish=resolve;}),'test'),{read:async()=>saved,write:async v=>{saved=v;}});
  await delayed.restore();const task=delayed.browserLogin(async()=> 'returned-test',active.signal);
  while(!finish)await new Promise(resolve=>setTimeout(resolve,0));
  active.abort();finish(new Response(JSON.stringify(me)));await task;
  assert.equal(delayed.snapshot().phase,'login');assert.deepEqual(JSON.parse(saved),{origin});
});
