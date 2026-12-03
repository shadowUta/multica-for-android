import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AuthError} from '../src/auth.ts';
import {effectiveDays,grains,loadUsage,standalone,todayInZone,usageOptions,type UsageOptions} from '../src/usageDashboard.ts';
import type {WorkspaceConnection} from '../src/workspaces.ts';
import {usageCost} from '../src/usagePricing.ts';

const workspace={id:'w',slug:'wa'};
const options:UsageOptions={agents:[{id:'a',name:'Agent',archived:false}],squads:[{id:'s',name:'Squad',archived:false}],projects:[],timezone:'Asia/Singapore',year:true,limit:null};
const filters={days:1 as const,timezone:'Asia/Singapore',project:'p',squad:''};
const now=new Date('2026-12-03T17:00:00Z');
const usage={model:'gpt-4o',provider:'openai',input_tokens:1_000_000,output_tokens:50,cache_read_tokens:0,cache_write_tokens:0,uncosted_input_tokens:1_000_000,cost_usd_ticks:5_000_000_000,task_count:200};
const run={total_seconds:78,task_count:2,failed_count:1,cancelled_count:0,metered_task_count:1};
function fixture(records:Record<string,unknown>,check?:(path:URL)=>void,limit?:number) {
  const request:WorkspaceConnection['request']=async(path,method,slug,_body,headers)=>{
    assert.equal(slug,workspace.slug); assert.equal(method,'GET');
    const url=new URL(path,'https://fixture.invalid'); check?.(url);
    const h=new Headers();
    if(limit)h.set('X-Dashboard-History-Limit-Days',String(limit));
    headers?.(h);
    const value=records[url.pathname];
    if(value instanceof Error)throw value;
    assert.notEqual(value,undefined,'unexpected request '+url.pathname);
    return value;
  };
  return {workspace,connection:{request} as WorkspaceConnection};
}
test('dated token/cost totals, run denominators and the week follow the viewer calendar, not an overfetched day',async()=>{
  assert.equal(todayInZone('Asia/Singapore',now),'2026-12-04');
  const sample=fixture({
    '/api/dashboard/usage/daily':[{...usage,date:'2026-12-03'},{...usage,date:'2026-12-04'}],
    '/api/dashboard/usage/by-agent':[{...usage,agent_id:'a'}],
    '/api/dashboard/runtime/daily':[{...run,date:'2026-12-03'}],
    '/api/dashboard/agent-runtime':[{...run,agent_id:'a'}],
  },url=>{
    assert.equal(url.searchParams.get('tz'),'Asia/Singapore');assert.equal(url.searchParams.get('project_id'),'p');
    assert.equal(url.searchParams.get('days'),url.pathname.endsWith('/daily')?'7':'1');
  });
  const r=await loadUsage(sample,filters,'usage','agent',options,now);
  assert.equal(r.summary.amount.tokens,1_000_050);assert.equal(r.summary.amount.cost,3);
  assert.equal(r.summary.amount.tasks,2);assert.equal(r.summary.amount.seconds,78);assert.equal(r.summary.amount.failed,1);
  assert.equal(r.daily[0].amount.tasks,0);assert.equal(r.weekly[0].amount.tasks,2);
  assert.equal(r.weekly[0].amount.tokens,2_000_100);assert.equal(r.ranking[0].missing,1);
  assert.equal(r.weekly[0].key,'2026-11-30');assert.equal(r.daily[0].costSplit.output,0.5);
});
test('squad ranking omits standalone work, masks invisible identities and expands the correct members',async()=>{
  const rows=['s','unknown',''].map(squad_id=>({...usage,squad_id,agent_id:squad_id==='s'?'a':'never-show'}));
  const sample=fixture({'/api/dashboard/usage/daily':[],'/api/dashboard/runtime/daily':[],
    '/api/dashboard/usage/by-squad':rows,'/api/dashboard/squad-runtime':[],'/api/dashboard/agent-runtime':[{...run,agent_id:'a'}]});
  const r=await loadUsage(sample,filters,'usage','squad',options,now);
  assert.deepEqual(r.ranking.map(b=>b.key),['s','__deleted_squads__']);assert.equal(r.members.get('s')?.[0].key,'a');
  assert.equal(r.members.get('__deleted_squads__')?.[0].key,'__deleted_agents__');assert.equal(r.summary.amount.tasks,2);
  await assert.rejects(loadUsage(sample,{...filters,squad:standalone},'usage','squad',options),AuthError);
});
test('failure counts include pre-start failures, use dated denominators and aggregate inaccessible agents without revealing their number',async()=>{
  const sample=fixture({'/api/dashboard/failures/daily':[
    {date:'2026-12-03',failure_reason:'timeout',task_count:41},{date:'2026-12-04',failure_reason:'',task_count:7},{date:'2026-12-04',failure_reason:'timeout',task_count:2}],
    '/api/dashboard/failures/by-agent':['secret','__restricted_agents__','a'].map(agent_id=>({agent_id,failure_reason:'timeout',task_count:1}))},
    url=>assert.equal(url.searchParams.get('squad_id'),standalone),1);
  const report=await loadUsage(sample,{...filters,squad:standalone},'errors','agent',options,now);
  assert.equal(report.limit,1);assert.equal(report.summary.amount.tasks,9);assert.equal(report.summary.amount.failed,2);
  assert.equal(report.weekly[0].reasons.get('timeout'),2);assert.equal(report.affectedAgents,2);
  assert.deepEqual(report.ranking.map(r=>r.key),['__unresolved_agents__','a']);
});
test('plan, feature flag, timezone and validation are scoped to their own service response',async()=>{
  assert.equal(effectiveDays(365,90,true),90);assert.equal(effectiveDays(365,null,false),180);
  assert.deepEqual(grains(7),['daily']);assert.deepEqual(grains(30),['daily','weekly']);assert.deepEqual(grains(365),['weekly']);
  const records={'/api/me':{timezone:'Pacific/Honolulu'},'/api/config':new AuthError('missing'),
    '/api/workspaces/w/features':{limits:{dashboard_history_days:30}},
    '/api/projects':{projects:[{id:'p',workspace_id:'w',title:'Project'}],has_more:false,total:1},'/api/squads':[],
    '/api/agents':[{id:'a',name:'Agent',workspace_id:'w'}]};
  const o=await usageOptions(fixture(records));
  assert.equal(o.timezone,'Pacific/Honolulu');assert.equal(o.limit,30);assert.equal(o.year,false);assert.equal(o.projects[0].id,'p');
  await assert.rejects(usageOptions(fixture({...records,'/api/agents':[{id:'a',name:'wrong',workspace_id:'other'}]})),AuthError);
  await assert.rejects(usageOptions(fixture({...records,'/api/workspaces/w/features':new AuthError('forbidden')})),AuthError);
  const unknown=usageCost('no-price','custom',1e10,{input:1,output:1,cacheWrite:0,cacheRead:0});
  assert.equal(unknown.usd,1);assert.equal(unknown.unpriced,true);
});
