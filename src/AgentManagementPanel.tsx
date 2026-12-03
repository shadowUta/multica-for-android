import { useCallback, useContext, useState } from 'react';
import { AppState, View } from 'react-native';
import { ConfirmAction, Field } from './AdminForm';
import { AgentAccess, AgentArguments, AgentEnvironment, AgentPersona, type Run } from './AgentDeploymentForms';
import { agentManagement, agentSkills, agentSquad, agentSquads, agentWakeups, archiveAgent, archivedAgents, bindSkill, bindSquad,
  wakeScopes, type AgentManagement, type ManagerScope } from './agentManagementApi';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { Choice } from './DefinitionEditor';
import { AgentProviderPanel } from './AgentProviderPanel';
import { RuntimeSkills, ServiceTier } from './AgentCapabilitiesPanel';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type ScopeProps={scope:ManagerScope;invalidation:number};
type SectionProps=ScopeProps & {agent:AgentManagement;busy:boolean;run:Run};
function Skills({scope,agent,busy,run,invalidation}:SectionProps) {
  const {styles}=useContext(ThemeContext);
  const read=useCallback(()=>agentSkills(scope,agent.id),[scope,agent.id]);
  const snapshot=useForegroundRead(read,30_000,invalidation), data=snapshot.data;
  const [adding,setAdding]=useState(false);
  function change(id:string,was:boolean|undefined,value:boolean|undefined) {
    run(async live=>{await bindSkill(scope,agent.id,id,was,value,live);return '已核对工作区技能绑定。';});
  }
  return <View style={styles.form}><ReadStatus {...snapshot} label="工作区技能" onRefresh={()=>void snapshot.refresh()}/>
    {data && <>{!data.bound.length && <EmptyState>尚未绑定工作区技能。</EmptyState>}
      {data.bound.map(x=><View style={styles.field} key={x.id}><Text style={styles.label}>{x.name} · {x.enabled?'已启用':'已停用'}</Text>
        {agent.editable && <View style={styles.actions}>
          <Button secondary title={(x.enabled?'停用':'启用')+x.name} disabled={busy} onPress={()=>change(x.id,x.enabled,!x.enabled)}/>
          <ConfirmAction title={'解除绑定 '+x.name} prompt={'解除与技能「'+x.name+'」的绑定？'} disabled={busy} run={()=>change(x.id,x.enabled,undefined)}/>
        </View>}</View>)}
      {agent.editable && <><Button secondary title={adding?'收起可用技能':'绑定工作区技能'} disabled={busy} expanded={adding} onPress={()=>setAdding(!adding)}/>
        {adding && (data.available.length?data.available.map(x=><Button key={x.id} secondary title={'绑定 '+x.name} disabled={busy} onPress={()=>change(x.id,undefined,true)}/>):<EmptyState>没有其他可绑定的工作区技能。</EmptyState>)}</>}
    </>}</View>;
}
function SquadBinding({scope,agent,busy,run,invalidation,squad}:{squad:string}&SectionProps) {
  const {styles}=useContext(ThemeContext);
  const read=useCallback(()=>agentSquad(scope,agent.id,squad),[scope,agent.id,squad]);
  const snapshot=useForegroundRead(read,30_000,invalidation),data=snapshot.data;
  return <View style={styles.form}><ReadStatus {...snapshot} label="小队绑定" onRefresh={()=>void snapshot.refresh()}/>
    {data && <SquadForm key={JSON.stringify([squad,data.role,data.canEdit])} data={data} busy={busy} save={next=>{
      run(async live=>{await bindSquad(scope,agent.id,squad,data.role,next,live);return '已核对小队成员和分工。';});}}/>}</View>;
}
function SquadForm({data,busy,save}:{data:Awaited<ReturnType<typeof agentSquad>>;busy:boolean;save:(value:string|undefined)=>void}) {
  const {styles}=useContext(ThemeContext),[job,setJob]=useState(data.role??'');
  return <View style={styles.form}><Text style={styles.label}>{data.leader?'小队负责人':data.role!==undefined?'小队成员':'尚未加入小队'}</Text>
    {data.canEdit ? <><Field label="智能体分工" value={job} set={setJob} editable={!busy}/>
      <Button title={data.role===undefined?'加入此小队':'保存小队分工'} disabled={busy || (data.role!==undefined && data.role===job.trim())} onPress={()=>save(job)}/>
      {data.role!==undefined && !data.leader && <ConfirmAction title="移出此小队" prompt="从此小队移除智能体？" disabled={busy} run={()=>save(undefined)}/>}</> :
      !!data.role && <Text style={styles.body}>{data.role}</Text>}</View>;
}
function Squads(props:SectionProps) {
  const {styles}=useContext(ThemeContext),[selected,select]=useState('');
  const read=useCallback(()=>agentSquads(props.scope),[props.scope]);
  const snapshot=useForegroundRead(read,30_000,props.invalidation), rows=snapshot.data;
  return <View style={styles.form}><ReadStatus {...snapshot} label="小队" onRefresh={()=>void snapshot.refresh()}/>
    {rows && (rows.length ? <><Choice label="选择小队" value={selected} items={[{id:'',name:'请选择'},...rows]} disabled={props.busy} onChange={select}/>
      {rows.some(x=>x.id===selected) && <SquadBinding key={selected} {...props} squad={selected}/>}</>:<EmptyState>暂无可见小队。</EmptyState>)}</View>;
}
function Wakeups({scope,agent,invalidation}:SectionProps) {
  const {styles}=useContext(ThemeContext),[filter,setFilter]=useState('active'),[offset,setOffset]=useState(0);
  const read=useCallback(()=>agentWakeups(scope,agent.id,filter,offset),[scope,agent.id,filter,offset]);
  const snapshot=useForegroundRead(read,30_000,invalidation), page=snapshot.data;
  const kinds:Record<string,string>={event:'事件',at:'定时',cron:'日程',every:'间隔',system:'系统规则'};
  return <View style={styles.form}>
    <Choice label="唤醒状态" value={filter} items={Object.entries(wakeScopes).map(([id,name])=>({id,name}))} onChange={value=>{setFilter(value);setOffset(0);}}/>
    <ReadStatus {...snapshot} label="议题唤醒" onRefresh={()=>void snapshot.refresh()}/>
    {page && <>{page.items.length ? page.items.map(x=><View style={styles.field} key={x.id+':'+x.source}>
      <Text style={styles.label}>{x.identifier} · {x.title}</Text>
      <Text style={styles.rowCaption}>{kinds[x.kind]??x.kind} · 近 7 天运行 {x.runs} 次</Text>
      {!!x.next && <Text style={styles.rowCaption}>下次唤醒 {new Date(x.next).toLocaleString()}</Text>}
    </View>) : <EmptyState>此筛选范围内没有议题唤醒。</EmptyState>}
      <View style={styles.actions}>{offset>0 && <Button secondary title="上一页唤醒" onPress={()=>setOffset(offset-25)}/>}
        {page.total>offset+25 && <Button secondary title="下一页唤醒" onPress={()=>setOffset(offset+25)}/>}</View></>}
  </View>;
}
const sections={persona:'身份与开场白',access:'调用授权',skills:'工作区技能',localSkills:'设备本地技能',squads:'所属小队',wakeups:'议题唤醒',provider:'运行配置',tier:'模型服务等级',args:'执行参数',env:'环境变量',archive:'归档智能体'};
type Section=keyof typeof sections;
export function AgentManagementEntry(props:ScopeProps & {id:string;onChanged:()=>Promise<unknown>}) {
  const [open,setOpen]=useState(false);
  return <><Button secondary title={open?'收起高级设置':'身份、授权与部署'} expanded={open} onPress={()=>setOpen(!open)}/>
    {open && <Management {...props}/>}</>;
}
function Management({scope,id,invalidation,onChanged}:ScopeProps & {id:string;onChanged:()=>Promise<unknown>}) {
  const {styles}=useContext(ThemeContext),[section,setSection]=useState<Section>('persona'),[version,setVersion]=useState(0);
  const read=useCallback(()=>agentManagement(scope,id),[scope,id]), snapshot=useForegroundRead(read,20_000,invalidation);
  const agent=snapshot.data, action=useWorkspaceWrite(JSON.stringify([scope.workspace.id,scope.userId,id,section]));
  const run:Run=fn=>void action.run(async current=>{
    const live=()=>current() && AppState.currentState==='active';
    const result=await fn(live);
    if(live()){await Promise.all([onChanged(),snapshot.refresh()]);if(live())setVersion(n=>n+1);}
    return result;
  },snapshot.refresh);
  if (!agent) return <ReadStatus {...snapshot} label="高级设置" onRefresh={()=>void snapshot.refresh()}/>;
  function allowed(s:Section) {
    if(!agent) return false;
    if(s==='provider') return agent.editable && ['openclaw','qoder_cloud'].includes(agent.provider);
    if(s==='tier') return agent.editable && agent.provider==='codex';
    if(s==='localSkills') return !!agent.runtime && agent.provider!=='qoder_cloud';
    if(s==='args'||s==='env') return agent.editable && agent.provider!=='qoder_cloud' && (s==='env'||!!agent.provider);
    if(s==='skills') return agent.provider!=='qoder_cloud';
    return s!=='archive'||(agent.canArchive && !agent.archived);
  }
  const selected=allowed(section)?section:'persona';
  const props={scope,agent,busy:action.busy,run,invalidation};
  return <View style={styles.form}>
    <Choice label="高级设置" value={selected} items={(Object.keys(sections) as Section[]).filter(allowed).map(id=>({id,name:sections[id]}))}
      disabled={action.busy} onChange={v=>{setSection(v as Section);action.clearNotice();}}/>
    <View key={selected+':'+version} style={styles.form}>
      {selected==='persona' && <AgentPersona {...props}/>}
      {selected==='access' && <AgentAccess {...props}/>}
      {selected==='skills' && <Skills {...props}/>}
      {selected==='localSkills' && <RuntimeSkills {...props}/>}
      {selected==='tier' && <ServiceTier {...props}/>}
      {selected==='squads' && <Squads {...props}/>}
      {selected==='wakeups' && <Wakeups {...props}/>}
      {selected==='args' && <AgentArguments {...props}/>}
      {selected==='env' && <AgentEnvironment {...props}/>}
      {selected==='provider' && <AgentProviderPanel {...props}/>}
      {selected==='archive' && <ConfirmAction title="归档智能体" prompt="归档会取消此智能体等待中或正在运行的任务。可从团队目录恢复。" disabled={action.busy}
        run={()=>run(async live=>{await archiveAgent(scope,id,true,live);return '智能体已归档。';})}/>}
    </View>
    {agent.editable && !['archive','env','wakeups'].includes(selected) && <Button secondary title="重新载入此配置" disabled={action.busy} onPress={()=>void snapshot.refresh().then(()=>setVersion(n=>n+1))}/>}
    <WriteNotice text={action.notice}/>
  </View>;
}
export function ArchivedAgentsEntry(props:ScopeProps & {onChanged:()=>Promise<unknown>}) {
  const [open,setOpen]=useState(false);
  return <><Button secondary title={open?'收起已归档智能体':'已归档智能体'} expanded={open} onPress={()=>setOpen(!open)}/>
    {open && <Archived {...props}/>}</>;
}
function Archived({scope,invalidation,onChanged}:ScopeProps & {onChanged:()=>Promise<unknown>}) {
  const {styles}=useContext(ThemeContext);
  const read=useCallback(()=>archivedAgents(scope),[scope]),snapshot=useForegroundRead(read,30_000,invalidation);
  const action=useWorkspaceWrite(scope.workspace.id+':'+scope.userId+':archived');
  return <View style={styles.form}><ReadStatus {...snapshot} label="已归档智能体" onRefresh={()=>void snapshot.refresh()}/>
    {snapshot.data?.length===0 && <EmptyState>当前没有已归档智能体。</EmptyState>}
    {snapshot.data?.map(x=><View key={x.id} style={styles.field}><Text style={styles.label}>{x.name}</Text>
      {x.manager && <ConfirmAction title={'恢复 '+x.name} prompt={'恢复智能体「'+x.name+'」？'} disabled={action.busy} run={()=>void action.run(async current=>{
        await archiveAgent(scope,x.id,false,()=>current() && AppState.currentState==='active');await onChanged();return '智能体已恢复。';},snapshot.refresh)}/>}</View>)}
    <WriteNotice text={action.notice}/></View>;
}
