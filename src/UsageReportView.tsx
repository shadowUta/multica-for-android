import { useContext, useState } from 'react';
import { View } from 'react-native';
import { ActionPressable, Button, EmptyState, Text, ThemeContext } from './controls';
import { grains, shiftDate, type Bucket, type Days, type Grain, type Grouping, type Metric, type UsageOptions, type UsageReport, type UsageTab } from './usageDashboard';

const metricLabels: Record<Metric,string> = {tokens:'Token 数',cost:'费用',seconds:'运行时长',tasks:'任务数'};
const metrics = Object.keys(metricLabels) as Metric[];
const number = (value:number) => value.toLocaleString('zh-CN');
function amount(metric:Metric, value:number) {
  if (metric==='cost') return 'US$'+value.toLocaleString('zh-CN', {minimumFractionDigits:2, maximumFractionDigits:value>0 && value<0.01 ? 6 : 2});
  if (metric==='seconds') {
    if (value<60) return number(value)+' 秒';
    const minutes=Math.floor(value/60);
    return minutes<60 ? number(minutes)+' 分' : number(Math.floor(minutes/60))+' 小时 '+(minutes%60)+' 分';
  }
  return number(value);
}
const rate = (b:Bucket) => b.amount.tasks ? b.amount.failed / b.amount.tasks : 0;
const percent = (n:number) => (100*n).toLocaleString('zh-CN',{maximumFractionDigits:1})+'%';
const reasons: Record<string,string[]> = {
  '认证与权限':['agent_error.provider_auth_or_access','agent_error.missing_config'],
  '限流与配额':['agent_error.provider_capacity_or_rate_limit','agent_error.provider_quota_limit'],
  '超时':['timeout','agent_error.agent_timeout','codex_semantic_inactivity'],
  '模型服务':['agent_error.provider_server_error','agent_error.provider_network','agent_error.model_not_found_or_unavailable','api_invalid_request'],
  '运行环境':['runtime_offline','runtime_recovery','queued_expired','agent_error.runtime_missing_executable','agent_error.runtime_version_unsupported','skill_bundle_unavailable','runtime_cli_timeout','environment_prepare_failed'],
  '智能体':['agent_error.process_failure','codex_resume_oversized','agent_error.empty_or_unparseable_output','agent_error.context_overflow','iteration_limit','agent_blocked'],
};
export function Choices<T extends string>({label,value,options,select}:{
  label:string; value:T; options:readonly {value:T;label:string}[]; select:(value:T)=>void;
}) {
  const {styles,colors}=useContext(ThemeContext);
  return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={styles.actions}>
    {options.map(opt=><ActionPressable key={opt.value} accessibilityRole="radio" accessibilityState={{checked:value===opt.value}}
      accessibilityLabel={label+' · '+opt.label} onPress={()=>select(opt.value)}
      style={{minHeight:44,minWidth:48,paddingHorizontal:12,paddingVertical:8,justifyContent:'center',borderRadius:8,
        borderWidth:1,borderColor:opt.value===value?colors.focus:colors.border,backgroundColor:opt.value===value?colors.secondary:colors.background}}>
      <Text style={[styles.label,opt.value===value && {color:colors.focus}]}>{opt.label}</Text>
    </ActionPressable>)}
  </View>;
}
function Stat({label,value,hint}:{label:string;value:string;hint?:string}) {
  const {styles,colors}=useContext(ThemeContext);
  return <View style={{minWidth:130,flexGrow:1,flexBasis:'44%',padding:12,borderWidth:1,borderColor:colors.border,borderRadius:10,gap:4}}>
    <Text style={styles.rowCaption}>{label}</Text><Text style={styles.name}>{value}</Text>{hint && <Text style={styles.rowCaption}>{hint}</Text>}
  </View>;
}
function Totals({report,tab}:{report:UsageReport;tab:UsageTab}) {
  const {styles}=useContext(ThemeContext);
  const b=report.summary, a=b.amount;
  return <View style={styles.field}>
    <View style={styles.actions}>
      {tab==='errors'? <>
        <Stat label="失败任务" value={number(a.failed)} hint={'共 '+number(a.tasks)+' 个已结束任务'} />
        <Stat label="失败率" value={a.tasks?percent(rate(b)):'—'} />
        <Stat label="出现失败的智能体" value={number(report.affectedAgents)} />
      </> : <>
        <Stat label="总费用" value={(a.unpriced?'≥ ':'')+amount('cost',a.cost)} hint={a.unpriced?'部分模型缺少价格':undefined}/>
        <Stat label="Token 总数" value={number(a.tokens)} />
        <Stat label="运行时长" value={amount('seconds',a.seconds)} />
        <Stat label="已运行任务" value={number(a.tasks)} hint={'失败 '+number(a.failed)+' · 已取消 '+number(a.cancelled)} />
      </>}
    </View>
    {tab==='usage' && <Text style={styles.rowCaption}>输入 {number(a.input)} · 输出 {number(a.output)} · 缓存读取 {number(a.cacheRead)} · 缓存写入 {number(a.cacheWrite)}</Text>}
  </View>;
}
const metricChoices=metrics.map(value=>({value,label:metricLabels[value]}));
function Trend({report,days,tab}:{report:UsageReport;days:Days;tab:UsageTab}) {
  const {styles,colors}=useContext(ThemeContext);
  const [metric,setMetric]=useState<Metric>('tokens');
  const [selectedGrain,setGrain]=useState<Grain>('daily');
  const [page,setPage]=useState(0);
  const [detail,setDetail]=useState(false);
  const allowed=grains(days), grain=allowed.includes(selectedGrain)?selectedGrain:allowed[0];
  const data=grain==='daily'?report.daily:report.weekly;
  const pageCount=Math.ceil(data.length/7), current=Math.min(page,pageCount-1);
  const end=data.length-current*7;
  const value=(b:Bucket)=>tab==='usage'?b.amount[metric]:b.amount.failed;
  const max=Math.max(1,...data.map(value));
  const today=report.daily[report.daily.length-1].day;
  const oldest=report.limit===null?'':shiftDate(today,1-report.limit);
  return <View style={styles.detailSection}>
    <Text accessibilityRole="header" style={styles.name}>{tab==='errors'?'失败趋势':'用量趋势'}</Text>
    {tab==='usage' && <Choices label="趋势指标" value={metric} options={metricChoices} select={setMetric}/>}
    {allowed.length>1 && <Choices label="趋势间隔" value={grain} options={allowed.map(value=>({value,label:value==='daily'?'按日':'按周'}))} select={g=>{setGrain(g);setPage(0);}}/>}
    {(tab==='errors' || metric!=='seconds') && <Button title={detail?'收起趋势明细':'查看趋势明细'} expanded={detail} secondary onPress={()=>setDetail(!detail)}/>}
    {data.slice(Math.max(0,end-7),end).map(b=>{
      const day=b.day;
      const start=oldest && oldest>day?oldest:day;
      const sunday=shiftDate(day,6), last=sunday>today?today:sunday;
      const label=grain==='daily'?day:start+' 至 '+last+(day!==start || sunday!==last?'（部分周）':'');
      return <View key={day} style={styles.field}>
        <Text style={styles.label}>{label}　{tab==='usage'?amount(metric,value(b)):number(value(b))+' 次'}</Text>
        <View style={{height:5,borderRadius:3,backgroundColor:colors.secondary}}>
          <View style={{height:5,borderRadius:3,width:(100*value(b)/max)+'%' as `${number}%`,backgroundColor:tab==='errors'?colors.errorText:colors.brand}}/>
        </View>
        {detail && (tab==='errors'?<Text style={styles.rowCaption}>失败 {b.amount.failed} / {b.amount.tasks} · {percent(rate(b))}</Text> :
          metric==='tasks'?<Text style={styles.rowCaption}>成功 {number(b.amount.tasks-b.amount.failed-b.amount.cancelled)} · 失败 {number(b.amount.failed)} · 已取消 {number(b.amount.cancelled)}</Text> :
          metric==='tokens'||metric==='cost'?<Text style={styles.rowCaption}>{(['input','output','cacheRead','cacheWrite'] as const)
            .map((key,i)=>['输入','输出','缓存读取','缓存写入'][i]+' '+(metric==='cost'?amount('cost',b.costSplit[key]):number(b.amount[key]))).join(' · ')}</Text>:null)}
      </View>;
    })}
    {pageCount>1 && <View style={styles.actions}>
      <Button title="更早" secondary disabled={current>=pageCount-1} onPress={()=>setPage(current+1)}/>
      <Button title="更近" secondary disabled={!current} onPress={()=>setPage(current-1)}/>
    </View>}
  </View>;
}
function FailureReasons({summary}:{summary:Bucket}) {
  const {styles}=useContext(ThemeContext);
  const [raw,setRaw]=useState(false);
  const byClass=new Map<string,number>();
  for (const [reason,n] of summary.reasons) {
    const group=Object.keys(reasons).find(key=>reasons[key].includes(reason)) ?? '其他';
    byClass.set(group,(byClass.get(group) ?? 0)+n);
  }
  return <View style={styles.detailSection}>
    <Text accessibilityRole="header" style={styles.name}>失败原因</Text>
    {!byClass.size?<EmptyState>所选期间没有失败任务。</EmptyState>:<>
      {[...byClass].sort((a,b)=>b[1]-a[1]).map(([key,n])=><Text key={key} style={styles.label}>{key}　{number(n)} 次 · {percent(n/summary.amount.failed)}</Text>)}
      <Button title={raw?'收起原因代码':'查看原因代码'} expanded={raw} secondary onPress={()=>setRaw(!raw)}/>
      {raw && [...summary.reasons].sort((a,b)=>b[1]-a[1]).map(([key,n])=><Text key={key} style={styles.rowCaption}>{key}　{number(n)} 次</Text>)}
    </>}
  </View>;
}
type RankMetric = Metric|'failed'|'rate';
function ranking(rows:Bucket[],metric:RankMetric) {
  const eligible=metric==='failed'||metric==='rate'?rows.filter(b=>b.amount.failed>0):rows;
  return [...eligible].sort((a,b)=>{
    if (metric==='rate') return Number(b.amount.tasks>=10)-Number(a.amount.tasks>=10) || rate(b)-rate(a) || b.amount.failed-a.amount.failed;
    if (metric==='failed') return b.amount.failed-a.amount.failed || rate(b)-rate(a);
    return b.amount[metric]-a.amount[metric];
  });
}
function rankValue(b:Bucket,metric:RankMetric) {
  if(metric==='failed'||metric==='rate') return number(b.amount.failed)+' / '+number(b.amount.tasks)+' 失败 · '+percent(rate(b))+(metric==='rate' && b.amount.tasks<10?'（少于 10 次）':'');
  if((metric==='tokens'||metric==='cost') && !b.hasUsage) return '未上报';
  const partial=(metric==='tokens'||metric==='cost') && b.missing>0 || metric==='cost' && b.amount.unpriced;
  return (partial?'≥ ':'')+amount(metric,b.amount[metric]);
}
function Ranking({report,options,tab,grouping,setGrouping,groupable}:{
  report:UsageReport;options:UsageOptions;tab:UsageTab;grouping:Grouping;setGrouping:(g:Grouping)=>void;groupable:boolean;
}) {
  const {styles}=useContext(ThemeContext);
  const [sort,setSort]=useState<RankMetric>(tab==='usage'?'tokens':'failed');
  const [limit,setLimit]=useState(10), [expanded,setExpanded]=useState('');
  const rank=ranking(report.ranking,sort);
  const names=new Map([...options.agents,...options.squads].map(a=>[a.id,a.name+(a.archived?'（已归档）':'')]));
  const name=(key:string)=>names.get(key) ?? (key==='__restricted_agents__'?'受限智能体':key==='__unresolved_agents__'?'其他智能体':key==='__deleted_squads__'?'历史小队':'历史智能体');
  const sortChoices=tab==='usage'?metricChoices:[{value:'failed' as const,label:'失败数'},{value:'rate' as const,label:'失败率'}];
  return <View style={styles.detailSection}>
    <Text accessibilityRole="header" style={styles.name}>{tab==='usage'?'用量排行':'失败排行'}</Text>
    {groupable && <Choices label="排行分组" value={grouping} options={[{value:'agent',label:'按智能体'},{value:'squad',label:'按小队'}]} select={setGrouping}/>}
    <Choices label="排行指标" value={sort} options={sortChoices} select={setSort}/>
    {!rank.length && <EmptyState>{tab==='errors'?'所选范围没有失败记录。':'所选范围没有排行记录。'}</EmptyState>}
    {rank.slice(0,limit).map(b=><View key={b.key} style={styles.field}>
      {grouping==='squad'?<Button title={name(b.key)} secondary expanded={expanded===b.key} onPress={()=>setExpanded(expanded===b.key?'':b.key)}/>:<Text style={styles.rowTitle}>{name(b.key)}</Text>}
      <Text style={styles.label}>{rankValue(b,sort)}</Text>
      {grouping==='squad' && expanded===b.key && ranking(report.members.get(b.key) ?? [],sort).map(c=><Text key={c.key} style={styles.rowCaption}>{name(c.key)}　{rankValue(c,sort)}</Text>)}
    </View>)}
    {limit<rank.length && <Button title="显示更多排行" secondary onPress={()=>setLimit(limit+10)}/>}
  </View>;
}
export function UsageReportView(props:{
  report:UsageReport;options:UsageOptions;tab:UsageTab;days:Days;grouping:Grouping;setGrouping:(g:Grouping)=>void;groupable:boolean;
}) {
  const {report,tab,days}=props;
  const b=report.summary;
  const empty=tab==='errors'? !b.amount.tasks : !b.hasUsage && !b.hasRuntime && !report.ranking.length;
  return <>
    {empty && <EmptyState>{tab==='errors'?'所选期间没有已结束的任务。':'所选期间尚无用量记录。'}</EmptyState>}
    <Totals report={report} tab={tab}/>
    {!empty && <Trend report={report} tab={tab} days={days}/>}
    {tab==='errors' && !empty && <FailureReasons summary={b}/>}
    <Ranking {...props}/>
  </>;
}
