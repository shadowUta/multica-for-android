import { AuthError, object } from './auth.ts';
import { assertWorkspace, pathId, requiredString, rows, type WorkspaceConnection, type WorkspaceScope } from './workspaces.ts';
import { listProjects } from './projects.ts';
import { usageCost } from './usagePricing.ts';

export const ranges = [1, 7, 30, 90, 180, 365] as const;
export type Days = typeof ranges[number];
export type Grain = 'daily' | 'weekly';
export const standalone = '__standalone__';
export type UsageFilters = { days: Days; timezone: string; project: string; squad: string };
export type UsageTab = 'usage' | 'errors';
export type Grouping = 'agent' | 'squad';
export type UsageName = { id: string; name: string; archived?: boolean };
type Scope = { connection: WorkspaceConnection; workspace: WorkspaceScope };
type Raw = Record<string, unknown>;
export type Metric = 'tokens' | 'cost' | 'seconds' | 'tasks';

function count(row: Raw, key: string, fallback?: number) {
  const n = row[key];
  if (n === undefined && fallback !== undefined) return fallback;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new AuthError('protocol');
  return n;
}
function text(value: unknown) {
  if (typeof value !== 'string') throw new AuthError('protocol');
  return value;
}
function date(value: unknown) {
  const day = text(value);
  const parsed = new Date(day+'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==day) throw new AuthError('protocol');
  return day;
}
export function shiftDate(day: string, offset: number) {
  const parsed = new Date(day+'T00:00:00Z');
  parsed.setUTCDate(parsed.getUTCDate()+offset);
  return parsed.toISOString().slice(0,10);
}
export function todayInZone(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  return ['year','month','day'].map(key => parts.find(p => p.type===key)?.value).join('-');
}
export function effectiveDays(selected: Days, limit: number|null, year: boolean) {
  const available = ranges.filter(days => (days !== 365 || year) && (limit == null || days <= limit));
  return available.includes(selected) ? selected : (available.at(-1) ?? 1);
}
export function grains(days: Days): Grain[] {
  if (days < 30) return ['daily'];
  return days > 90 ? ['weekly'] : ['daily','weekly'];
}
function monday(day: string) { return shiftDate(day,-((new Date(day+'T00:00:00Z').getUTCDay()+6)%7)); }

async function projects(s: Scope) {
  const result: UsageName[] = [];
  let offset: number|undefined = 0;
  while (offset !== undefined) {
    const page = await listProjects(s.connection,s.workspace,offset);
    result.push(...page.projects.map(p => ({id:p.id,name:p.title})));
    offset = page.nextOffset;
  }
  return result;
}
export async function usageOptions(s: Scope) {
  const get = (path:string) => s.connection.request(path,'GET',s.workspace.slug);
  const optional = async (path:string) => {
    try { return object(await get(path)); }
    catch (e) { if (e instanceof AuthError && e.kind==='missing') return {}; throw e; }
  };
  const [projectList,agents,squads,me,features,config] = await Promise.all([projects(s),get('/api/agents'),get('/api/squads'),get('/api/me'),
    optional('/api/workspaces/'+pathId(s.workspace.id)+'/features'),optional('/api/config')]);
  const names = (raw:unknown) => rows(raw).map(row => {
    assertWorkspace(row,s.workspace);
    return {id:pathId(row.id),name:requiredString(row.name),archived:!!row.archived_at};
  });
  let timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const preference = object(me).timezone;
  if (typeof preference==='string' && preference.trim()) {
    try { todayInZone(preference); timezone=preference; } catch { /* Use the device zone if the saved preference is invalid. */ }
  }
  const limit = object(features.limits ?? {}).dashboard_history_days ?? null;
  if (limit !== null && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1)) throw new AuthError('protocol');
  return { projects:projectList, agents:names(agents), squads:names(squads), timezone, limit:limit as number|null,
    year:object(config.feature_flags ?? {}).dashboard_history_365d === true };
}
export type UsageOptions = Awaited<ReturnType<typeof usageOptions>>;
export function emptyAmount() {
  return {tokens:0,input:0,output:0,cacheRead:0,cacheWrite:0,cost:0,unpriced:false,seconds:0,tasks:0,failed:0,cancelled:0};
}
export type Amount = ReturnType<typeof emptyAmount>;
export type Bucket = { key:string; day:string; amount:Amount; costSplit:ReturnType<typeof usageCost>['split']; missing:number; hasUsage:boolean; hasRuntime:boolean; reasons:Map<string,number> };
function bucket(key:string,day=''): Bucket {
  return {key,day,amount:emptyAmount(),costSplit:{input:0,output:0,cacheRead:0,cacheWrite:0},missing:0,hasUsage:false,hasRuntime:false,reasons:new Map()};
}
function getBucket(map:Map<string,Bucket>,key:string) {
  let value=map.get(key);
  if (!value) { value=bucket(key); map.set(key,value); }
  return value;
}
function tokens(row:Raw,target:Bucket, useTaskFallback=true) {
  const input=count(row,'input_tokens'), output=count(row,'output_tokens');
  const cacheRead=count(row,'cache_read_tokens'), cacheWrite=count(row,'cache_write_tokens');
  const ticks=count(row,'cost_usd_ticks',0);
  const withSplit = row.uncosted_input_tokens!==undefined;
  const uncosted = (key:string,all:number) => {
    const n=withSplit ? count(row,'uncosted_'+key,0) : ticks>0 ? 0 : all;
    if(n>all) throw new AuthError('protocol');
    return n;
  };
  const cost=usageCost(text(row.model),text(row.provider ?? ''),ticks,{
    input:uncosted('input_tokens',input), output:uncosted('output_tokens',output),
    cacheRead:uncosted('cache_read_tokens',cacheRead), cacheWrite:uncosted('cache_write_tokens',cacheWrite),
  },{input,output,cacheRead,cacheWrite});
  for (const key of ['input','output','cacheRead','cacheWrite'] as const) target.costSplit[key]+=cost.split[key];
  const a=target.amount;
  a.tokens+=input+output+cacheRead+cacheWrite; a.input+=input; a.output+=output;
  a.cacheRead+=cacheRead; a.cacheWrite+=cacheWrite; a.cost+=cost.usd; a.unpriced ||= cost.unpriced;
  target.hasUsage=true;
  const tasks=count(row,'task_count');
  if (useTaskFallback && !target.hasRuntime) a.tasks+=tasks;
}
function runtime(row:Raw,target:Bucket) {
  const a=target.amount;
  if (!target.hasRuntime) a.tasks=0;
  target.hasRuntime=true;
  const tasks=count(row,'task_count');
  a.tasks+=tasks; a.seconds+=count(row,'total_seconds'); a.failed+=count(row,'failed_count'); a.cancelled+=count(row,'cancelled_count',0);
  target.missing+=Math.max(0,tasks-count(row,'metered_task_count',tasks));
}
function failures(row:Raw,target:Bucket) {
  const reason=text(row.failure_reason), tasks=count(row,'task_count');
  target.amount.tasks+=tasks;
  if (!reason) return;
  target.amount.failed+=tasks;
  target.reasons.set(reason,(target.reasons.get(reason) ?? 0)+tasks);
}
function add(target:Bucket,source:Bucket) {
  for (const key of ['tokens','input','output','cacheRead','cacheWrite','cost','seconds','tasks','failed','cancelled'] as const) target.amount[key]+=source.amount[key];
  for (const key of ['input','output','cacheRead','cacheWrite'] as const) target.costSplit[key]+=source.costSplit[key];
  target.amount.unpriced ||= source.amount.unpriced;
  target.missing+=source.missing; target.hasUsage ||= source.hasUsage; target.hasRuntime ||= source.hasRuntime;
  for (const [reason,qty] of source.reasons) target.reasons.set(reason,(target.reasons.get(reason) ?? 0)+qty);
}
export type UsageReport = {
  summary:Bucket; daily:Bucket[]; weekly:Bucket[]; ranking:Bucket[]; members:Map<string,Bucket[]>; limit:number|null; affectedAgents:number;
};
export async function loadUsage(s:Scope, filters:UsageFilters, tab:UsageTab, grouping:Grouping, options:UsageOptions, now=new Date()):Promise<UsageReport> {
  const {days,project,squad,timezone}=filters;
  if (!ranges.includes(days) || (squad && grouping==='squad')) throw new AuthError('request');
  const today=todayInZone(timezone,now);
  let limit=options.limit;
  const query = async (part:string,n:number) => {
    const params=new URLSearchParams({days:String(n),tz:timezone});
    if (project) params.set('project_id',pathId(project));
    if (squad) params.set('squad_id',squad===standalone?squad:pathId(squad));
    const result = await s.connection.request('/api/dashboard/'+part+'?'+params.toString(),'GET',s.workspace.slug,undefined,headers=>{
      const raw=headers?.get('X-Dashboard-History-Limit-Days');
      if (raw && /^[1-9]\d*$/.test(raw)) limit=Math.min(limit ?? Infinity,Number(raw));
    });
    return rows(result);
  };
  const wide=Math.ceil(days/7)*7;
  const by=grouping==='agent'?'by-agent':'by-squad';
  const [dailyUsage,rankUsage,dailyRuns,rankRuns,allRuns] = tab==='usage'
    ? await Promise.all([query('usage/daily',wide),query('usage/'+by,days),query('runtime/daily',wide),
      query(grouping==='agent'?'agent-runtime':'squad-runtime',days),grouping==='squad'?query('agent-runtime',days):Promise.resolve(undefined)])
    : await Promise.all([query('failures/daily',wide),query('failures/'+by,days),[],[],
      grouping==='squad'?query('failures/by-agent',days):undefined]);
  const start=shiftDate(today,1-days);
  const firstWeek=shiftDate(monday(today),7-wide);
  const firstAllowed=limit===null?'':shiftDate(today,1-limit);
  const summary=bucket('total');
  const daily=new Map<string,Bucket>(), weekly=new Map<string,Bucket>(), ranking=new Map<string,Bucket>();
  const members=new Map<string,Map<string,Bucket>>();
  for(let d=start;d<=today;d=shiftDate(d,1)) daily.set(d,bucket(d,d));
  for(let d=firstWeek;d<=today;d=shiftDate(d,7)) weekly.set(d,bucket(d,d));
  const agents=new Set(options.agents.map(a=>a.id)), squads=new Set(options.squads.map(a=>a.id));
  const agentKey=(key:string) => agents.has(key) ? key : tab==='errors' ? '__unresolved_agents__' : key==='__restricted_agents__' ? key : '__deleted_agents__';
  function dailyRow(row:Raw,apply:(row:Raw,b:Bucket)=>void) {
    const d=date(row.date);
    if (d>today || (firstAllowed && d<firstAllowed)) return;
    const day=daily.get(d), week=weekly.get(monday(d));
    if (day) apply(row,day);
    if (week) apply(row,week);
  }
  function rankedRow(row:Raw,apply:(row:Raw,b:Bucket)=>void) {
    const id=agentKey(text(row.agent_id));
    if (grouping==='agent') { apply(row,getBucket(ranking,id)); return; }
    const squadId=text(row.squad_id);
    if (!squadId) return;
    const key=squads.has(squadId)?squadId:'__deleted_squads__';
    let children=members.get(key);
    if (!children) {children=new Map();members.set(key,children);}
    apply(row,getBucket(children,id));
  }
  const apply=tab==='usage'?tokens:failures;
  for (const row of dailyUsage) dailyRow(row,tab==='usage' ? (value,b) => tokens(value,b,false) : failures);
  for (const row of rankUsage) rankedRow(row,apply);
  for (const row of dailyRuns) dailyRow(row,runtime);
  for (const row of rankRuns) rankedRow(row,runtime);
  for (const [key,children] of members) for(const child of children.values()) add(getBucket(ranking,key),child);
  for (const b of daily.values()) add(summary,b);
  if (tab==='usage') {
    // Desktop's four KPIs use dated token/cost rows and the live agent run totals.
    summary.amount.tasks=0; summary.amount.seconds=0; summary.amount.failed=0; summary.amount.cancelled=0;
    for (const row of allRuns ?? rankRuns) runtime(row,summary);
  }
  const affectedAgents=tab==='errors' ? new Set((allRuns ?? rankUsage).filter(row=>text(row.failure_reason) && count(row,'task_count')>0)
    .map(row=>agentKey(text(row.agent_id)))).size : 0;
  return {summary, affectedAgents, daily:[...daily.values()],weekly:[...weekly.values()], ranking:[...ranking.values()],
    members:new Map([...members].map(([key,children])=>[key,[...children.values()]])),limit};
}
