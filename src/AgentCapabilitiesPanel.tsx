import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {AppState,View} from 'react-native';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {Choice} from './DefinitionEditor';
import {type Run} from './AgentDeploymentForms';
import {type AgentManagement,type ManagerScope} from './agentManagementApi';
import {runtimeSkills,toggleRuntimeSkill,tierChoices,saveTier} from './agentRuntimeCapabilities';
import {useForegroundRead} from './useForegroundRead';
type Props={scope:ManagerScope;agent:AgentManagement;invalidation:number;busy:boolean;run:Run};
function useActive(){
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  return useCallback(()=>mounted.current && AppState.currentState==='active',[]);
}
export function RuntimeSkills({scope,agent,invalidation,busy,run}:Props){
  const {styles}=useContext(ThemeContext),live=useActive();
  const read=useCallback(()=>runtimeSkills(scope,agent.id,live),[scope,agent.id,live]);
  const snapshot=useForegroundRead(read,120_000,invalidation),data=snapshot.data;
  const meaning={unsupported:'设备未提供本地技能目录。',offline:'运行设备当前离线。',remote:'此智能体没有使用本地设备。',inaccessible:'当前账号没有读取该设备的权限。',unbound:'智能体尚未绑定设备。'};
  return <View style={styles.form}><ReadStatus {...snapshot} label="设备本地技能" onRefresh={()=>void snapshot.refresh()}/>
    {data && (data.state==='ready'?data.items.length?data.items.map(x=><View style={styles.field} key={JSON.stringify([x.key,x.root,x.plugin])}>
      <Text style={styles.label}>{x.name} · {x.enabled?'启用':'停用'}</Text>{!!x.description && <Text style={styles.rowCaption}>{x.description}</Text>}
      {agent.editable && x.controllable && <Button secondary disabled={busy} title={(x.enabled?'停用 ':'启用 ')+x.name} onPress={()=>run(async live=>{
        await toggleRuntimeSkill(scope,agent.id,x,live);return '已核对此智能体的设备技能状态。';})}/>}</View>):<EmptyState>设备未报告本地技能。</EmptyState>:
      <Text style={styles.body}>{meaning[data.state]}</Text>)}</View>;
}
export function ServiceTier({scope,agent,invalidation,busy,run}:Props){
  const {styles}=useContext(ThemeContext),live=useActive(),[base]=useState(agent),[tier,setTier]=useState(base.serviceTier);
  const read=useCallback(()=>tierChoices(scope,base,live),[scope,base,live]),snapshot=useForegroundRead(read,120_000,invalidation);
  const options=(snapshot.data??[{id:'',name:'沿用设备默认值'}]).slice();
  if(base.serviceTier && !options.some(x=>x.id===base.serviceTier))options.push({id:base.serviceTier,name:base.serviceTier+' · 当前配置'});
  return <View style={styles.form}><ReadStatus {...snapshot} label="模型服务等级" onRefresh={()=>void snapshot.refresh()}/>
    <Choice label="Codex 服务等级" value={tier} items={options} disabled={busy || options.length===1} onChange={setTier}/>
    <Button title="保存服务等级" disabled={busy || tier===base.serviceTier} onPress={()=>run(async live=>{
      await saveTier(scope,base,tier,live);return '已读回服务等级。';})}/></View>;
}
