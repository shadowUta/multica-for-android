import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import {Field} from './AdminForm';
import {agentsForApps,agentAppAccess,appActivity,appRules,appTools,classifyTool,classNames,saveAppRule,setAgentApp,
  type ActionClass,type AppScope} from './connectedApps';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {displayTime} from './MessageMetadata';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';
type Props=IntegrationPanelProps & {slug:string;kind:AppScope;admin:boolean};
const outcomes:Record<string,string>={ok:'成功',error:'失败',blocked:'已阻止',pending:'待处理',approved:'已批准',rejected:'已拒绝',rate_limited:'达到频率上限',quota_exceeded:'超出配额'};
export function AppActivityPanel({scope,slug,kind,invalidation}:Props) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>appActivity(scope,slug,kind),[scope,slug,kind]),30_000,invalidation);
  return <View style={styles.form}><ReadStatus {...read} label="应用活动" onRefresh={()=>void read.refresh()}/>
    {read.data?.map(r=><View style={styles.listRow} key={r.id}><Text style={styles.rowTitle}>{r.tool}</Text>
      <Text style={styles.rowCaption}>{classNames[r.type]} · {outcomes[r.outcome]||r.outcome} · {displayTime(r.at)}</Text></View>)}
    {read.data?.length===0&&<EmptyState>暂无此账号的工具调用。</EmptyState>}</View>;
}
export function AppRulePanel({scope,slug,kind,invalidation,admin,onBusy}:Props) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>appRules(scope,slug,kind),[scope,slug,kind]),30_000,invalidation);
  const action=useIntegrationAction(slug+kind,onBusy);
  const [change,setChange]=useState<{type:ActionClass;policy:'allow'|'block'|'';base:NonNullable<typeof read.data>}>();
  const policies={allow:'允许',block:'阻止','':'恢复默认'};
  return <View style={styles.form}><ReadStatus {...read} label="账号规则" onRefresh={()=>void read.refresh()}/>
    {read.data?.map(r=><View key={r.type} style={styles.detailSection}><Text style={styles.rowTitle}>{classNames[r.type]} · {r.policy==='block'?'阻止':'允许'}</Text>
      <Text style={styles.rowCaption}>{r.custom?'自定义规则':'默认规则'}</Text>
      {(admin||kind==='personal')&&(change?.type===r.type?<><Text style={styles.body}>将{classNames[r.type]}规则改为「{policies[change.policy]}」？</Text>
        <View style={styles.actions}><Button title="确认更改规则" disabled={action.busy} onPress={()=>void action.run(async live=>{
          await saveAppRule(scope,slug,kind,change.base,r.type,change.policy,live);if(live())setChange(undefined);return '账号规则已更新。';
        },read.refresh)}/><Button secondary title="取消" disabled={action.busy} onPress={()=>setChange(undefined)}/></View></>:
        <View style={styles.actions}>{(['allow','block',''] as const).filter(p=>p?p!==r.policy:r.custom).map(p=>
          <Button secondary key={p} title={policies[p]} onPress={()=>setChange({type:r.type,policy:p,base:read.data!})}/>)}</View>)}
    </View>)}<WriteNotice text={action.notice}/></View>;
}
export function AppToolsPanel({scope,slug,invalidation,admin,onBusy}:Props) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>appTools(scope,slug),[scope,slug]),40_000,invalidation);
  const action=useIntegrationAction(slug,onBusy);
  const [query,setQuery]=useState('');
  const [limit,setLimit]=useState(25);
  const [change,setChange]=useState<{tool:NonNullable<typeof read.data>[number];type:ActionClass|''}>();
  const [edit,setEdit]=useState('');
  const found=read.data?.filter(t=>(t.name+t.id).toLowerCase().includes(query.toLowerCase()));
  return <View style={styles.form}><ReadStatus {...read} label="可用工具" onRefresh={()=>void read.refresh()}/>
    {found&&<><Field label="筛选工具" value={query} set={v=>{setQuery(v);setLimit(25);}}/>
      {found.slice(0,limit).map(t=><View key={t.id} style={styles.detailSection}>
        <Text style={styles.rowTitle}>{t.name}</Text><Text style={styles.rowCaption}>{t.id} · {classNames[t.type]}</Text>
        {!!t.description&&<Text style={styles.body}>{t.description}</Text>}
        {admin&&(edit!==t.id?<Button secondary title="更改工具分类" onPress={()=>{setEdit(t.id);setChange(undefined);}}/>:
          change?<><Text style={styles.body}>工具分类改为「{change.type?classNames[change.type]:'自动分类'}」后，对此工具应用相应的账号规则。</Text>
            <Button title="确认更改分类" disabled={action.busy} onPress={()=>void action.run(async live=>{
              await classifyTool(scope,slug,change.tool,change.type,live);if(live()){setEdit('');setChange(undefined);}return '工具分类已更新。';
            },read.refresh)}/><Button secondary title="取消" onPress={()=>setEdit('')}/></>:
          <View style={styles.actions}>{(Object.keys(classNames) as ActionClass[]).map(k=><Button secondary key={k} title={classNames[k]}
            onPress={()=>setChange({tool:t,type:k})}/>)}{t.overridden&&<Button secondary title="恢复自动分类" onPress={()=>setChange({tool:t,type:''})}/>}</View>)}
      </View>)}{!found.length&&<EmptyState>没有匹配的工具。</EmptyState>}{found.length>limit&&<Button secondary title="更多工具" onPress={()=>setLimit(n=>n+25)}/>}</>}
    <WriteNotice text={action.notice}/></View>;
}
export function AppAgentsPanel(props:Props) {
  const {scope,invalidation,slug}=props;
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>agentsForApps(scope),[scope]),30_000,invalidation);
  const [agent,setAgent]=useState('');
  const selected=read.data?.find(a=>a.id===agent);
  return <View style={styles.form}><ReadStatus {...read} label="工作区智能体" onRefresh={()=>void read.refresh()}/>
    {selected?<><Text style={styles.rowTitle}>{selected.name}</Text><AgentGrant key={agent+slug+props.kind} {...props} agent={agent} editable={selected.editable}/>
      <Button title="选择其他智能体" secondary onPress={()=>setAgent('')}/></>:read.data?.map(a=><Button key={a.id} secondary title={a.name} onPress={()=>setAgent(a.id)}/>)}
    {read.data?.length===0&&<EmptyState>暂无智能体。</EmptyState>}</View>;
}
function AgentGrant({scope,slug,kind,admin,agent,editable,onBusy,invalidation}:Props&{agent:string;editable:boolean}) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>agentAppAccess(scope,agent),[scope,agent]),25_000,invalidation);
  const grant=read.data?.find(a=>a.slug===slug);
  const action=useIntegrationAction(agent,onBusy);
  const [pending,setPending]=useState<{level:'read'|'write'|'';base:NonNullable<typeof read.data>}>();
  const label=(level:string)=>level==='read'?'只读':level?'可写':'移除授权';
  return <View style={styles.form}><ReadStatus {...read} label="智能体授权" onRefresh={()=>void read.refresh()}/>
    {read.data&&<><Text style={styles.body}>{grant?(grant.kind==='team'?'团队账号':'个人账号')+' · '+label(grant.level):'尚未授权此应用。'}</Text>
      {editable&&(admin||kind==='personal'&&grant?.kind!=='team')&&<>
        {pending?<><Text style={styles.body}>确认将「{slug}」设为{label(pending.level)}？</Text>
          <Button title="确认智能体授权" disabled={action.busy} onPress={()=>void action.run(async live=>{
            await setAgentApp(scope,agent,slug,pending.base,kind,pending.level,live);if(live())setPending(undefined);return '智能体授权已更新。';
          },read.refresh)}/><Button secondary title="取消" onPress={()=>setPending(undefined)}/></>:
        <View style={styles.actions}>{(['read','write',''] as const).filter(l=>!!l||!!grant).map(l=><Button key={l} secondary danger={!l} title={label(l)}
          onPress={()=>setPending({level:l,base:read.data!})}/>)}</View>}</>}</>}<WriteNotice text={action.notice}/></View>;
}
