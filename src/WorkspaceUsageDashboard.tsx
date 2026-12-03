import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { Choices, UsageReportView } from './UsageReportView';
import { effectiveDays, loadUsage, ranges, shiftDate, standalone, todayInZone, usageOptions,
  type Days, type Grouping, type UsageName, type UsageOptions, type UsageTab } from './usageDashboard';
import type { Workspace, WorkspaceConnection } from './workspaces';

type Props={workspace:Workspace;connection:WorkspaceConnection;invalidation:number};
const period=(days:number)=>days===1?'今天':'近 '+days+' 天';
function Selector({label,value,options,onSelect}:{label:string;value:string;options:UsageName[];onSelect:(id:string)=>void}) {
  const {styles}=useContext(ThemeContext);
  const [open,setOpen]=useState(false);
  const name=options.find(x=>x.id===value)?.name ?? '已不可用';
  return <View style={styles.field}>
    <Button title={label+' · '+name} expanded={open} secondary onPress={()=>setOpen(!open)}/>
    {open && <Choices label={label} value={value} options={options.map(x=>({value:x.id,label:x.name}))}
      select={id=>{onSelect(id);setOpen(false);}}/>}
  </View>;
}
export function WorkspaceUsageDashboard(props:Props) {
  return <Dashboard key={JSON.stringify([props.workspace.id,props.workspace.slug])} {...props}/>;
}
function Dashboard({workspace,connection,invalidation}:Props) {
  const {styles}=useContext(ThemeContext);
  const scope=useMemo(()=>({connection,workspace:{id:workspace.id,slug:workspace.slug}}),[connection,workspace.id,workspace.slug]);
  const cached=useRef<{scope:typeof scope;options:UsageOptions;fingerprint:string}>(undefined);
  const readOptions=useCallback(async()=>{
    const options=await usageOptions(scope), fingerprint=JSON.stringify(options);
    if (cached.current?.scope===scope && cached.current.fingerprint===fingerprint) return cached.current.options;
    cached.current={scope,options,fingerprint};
    return options;
  },[scope]);
  const meta=useRead(readOptions,60_000,invalidation);
  const options=meta.data;
  const [selected,setDays]=useState<Days>(30);
  const [project,setProject]=useState(''), [squad,setSquad]=useState('');
  const [group,setGroup]=useState<Grouping>('agent'), [tab,setTab]=useState<UsageTab>('usage');
  const [filtersOpen,setFiltersOpen]=useState(false);
  const [observed,setObserved]=useState<{options:UsageOptions;limit:number}>();
  const limit=options && observed?.options===options ? Math.min(options.limit ?? Infinity,observed.limit) : options?.limit ?? null;
  const days=effectiveDays(selected,limit,options?.year ?? false);
  const tz=options?.timezone ?? 'UTC';
  const valid=!!options && (!project || options.projects.some(p=>p.id===project)) &&
    (!squad || squad===standalone || options.squads.some(p=>p.id===squad));
  const groupable=!squad && !!options?.squads.length;
  const grouping=groupable?group:'agent';
  const readReport=useCallback(()=>loadUsage(scope,{days,timezone:tz,project,squad},tab,grouping,options!),[scope,days,tz,project,squad,tab,grouping,options]);
  const recheck=useCallback(()=>{void meta.refresh();},[meta.refresh]);
  const read=useRead(readReport,60_000,invalidation,undefined,valid,recheck);
  const report=read.data;
  useEffect(()=>{
    if (options && report?.limit!=null && report.limit<(limit ?? Infinity)) setObserved({options,limit:report.limit});
  },[options,report,limit]);
  const refresh=()=>{void meta.refresh();if(valid)void read.refresh();};
  const today=todayInZone(tz), start=shiftDate(today,1-days);
  const selectedLabels=options && [options.projects.find(p=>p.id===project)?.name,
    squad===standalone?'无小队':options.squads.find(s=>s.id===squad)?.name].filter(Boolean).join(' · ');
  const show=report && (report.limit===null || report.limit>=days) && valid && options;
  const source=options && valid ? read : meta;
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent,styles.widePane]} keyboardShouldPersistTaps="handled">
    <ReadStatus heading="用量看板" label="用量" error={meta.error ?? source.error} loading={source.loading} updated={source.updated} onRefresh={refresh}/>
    {options && <>
      <Choices label="看板视图" value={tab} options={[{value:'usage',label:'用量'},{value:'errors',label:'错误'}]} select={setTab}/>
      <Button title={'筛选 · '+period(days)+(selectedLabels?' · '+selectedLabels:'')} expanded={filtersOpen} secondary onPress={()=>setFiltersOpen(!filtersOpen)}/>
      {filtersOpen && <View style={styles.detailSection}>
        <Text style={styles.label}>日期范围</Text>
        <Choices label="日期范围" value={String(days)} options={ranges.filter(n=>(n!==365 || options.year) && (limit===null || n<=limit))
          .map(n=>({value:String(n),label:period(n)}))} select={v=>setDays(Number(v) as Days)}/>
        {limit!==null && <Text style={styles.rowCaption}>当前工作区最多可查看 {limit} 天历史。</Text>}
        <Selector label="项目" value={project} options={[{id:'',name:'全部项目'},...options.projects]} onSelect={setProject}/>
        <Selector label="小队" value={squad} options={[{id:'',name:'全部小队'},{id:standalone,name:'无小队'},...options.squads.filter(s=>!s.archived)]} onSelect={setSquad}/>
      </View>}
      <Text style={styles.rowCaption}>{start===today?today:start+' 至 '+today} · {tz}</Text>
      {!valid && <><EmptyState>所选项目或小队已不可用。</EmptyState><Button title="查看全部项目和小队" secondary onPress={()=>{setProject('');setSquad('');}}/></>}
      {show && <UsageReportView key={JSON.stringify([project,squad,days,tab])} report={report} tab={tab} options={options}
        days={days} grouping={grouping} setGrouping={setGroup} groupable={groupable}/>}
    </>}
  </ScrollView>;
}
