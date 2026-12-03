import { useContext, useState } from 'react';
import { AppState, View } from 'react-native';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import { Button, Text, ThemeContext } from './controls';
import { Field, ConfirmAction } from './AdminForm';
import { Choice } from './DefinitionEditor';
import { changeEnv, envKeys, type EnvKeys } from './agentDeploymentEnv';
import { avatars, same, saveAccess, saveArgs, savePersona, type AgentManagement, type ManagerScope } from './agentManagementApi';

export type Run = (work:(live:()=>boolean)=>Promise<string>)=>void;
type Props = {scope:ManagerScope;agent:AgentManagement;busy:boolean;run:Run};
export function AgentPersona({scope,agent,busy,run}:Props) {
  const {styles}=useContext(ThemeContext);
  const [base]=useState(agent),[avatar,setAvatar]=useState(base.avatar),[starters,set]=useState(base.starters);
  const choices=[{id:'',name:'默认头像'},...avatars.map(id=>({id,name:id.slice(6)}))];
  if (avatar && !choices.some(x=>x.id===avatar)) choices.unshift({id:avatar,name:'当前头像'});
  const change=(index:number,field:'label'|'prompt',value:string)=>set(starters.map((x,i)=>i===index?{...x,[field]:value}:x));
  return <View style={styles.form}>
    <Text style={styles.label}>智能体所有者</Text><Text style={styles.body}>{agent.ownerName || '未指定'}</Text>
    {agent.editable ? <Choice label="智能体头像" value={avatar} items={choices} onChange={setAvatar} disabled={busy}/> :
      <Text style={styles.body}>{agent.avatar.startsWith('emoji:')?agent.avatar.slice(6):'智能体头像'}</Text>}
    <Text accessibilityRole="header" style={styles.name}>对话开场白</Text>
    {starters.map((x,i)=><View key={i} style={styles.field}>
      <Field label={'开场白标题 '+(i+1)} value={x.label} set={v=>change(i,'label',v)} editable={!busy && agent.editable}/>
      <Field label={'开场提示 '+(i+1)} value={x.prompt} set={v=>change(i,'prompt',v)} multiline editable={!busy && agent.editable}/>
      {agent.editable && <Button title={'移除开场白 '+(i+1)} secondary disabled={busy} onPress={()=>set(starters.filter((_,n)=>n!==i))}/>}
    </View>)}
    {!starters.length && <Text style={styles.body}>当前使用默认开场白。</Text>}
    {agent.editable && <>{starters.length<3 && <Button title="添加开场白" secondary disabled={busy} onPress={()=>set([...starters,{label:'',prompt:''}])}/>}
      <Button title="保存身份设置" disabled={busy || (avatar===base.avatar && same(starters,base.starters)) || starters.some(x=>!x.label.trim() || !x.prompt.trim())}
        onPress={()=>run(async live=>{await savePersona(scope,base,{avatar,starters},live);return '已核对智能体头像和开场白。';})}/></>}
  </View>;
}
type Selection='private'|'workspace'|'selected';
export function AgentAccess({scope,agent,busy,run}:Props) {
  const {styles}=useContext(ThemeContext),[base]=useState(agent);
  const initial:Selection=base.mode==='private'?'private':base.targets.some(t=>t.type==='workspace')?'workspace':'selected';
  const [mode,setMode]=useState<Selection>(initial),[selected,setSelected]=useState(base.targets.filter(t=>t.type==='member').map(t=>t.id));
  const [confirm,setConfirm]=useState(false);
  const teams=base.targets.filter(t=>t.type==='team');
  const options=[{id:'private',name:'仅所有者'},{id:'workspace',name:'整个工作区'},{id:'selected',name:'指定成员'}];
  if (!agent.ownerCanShare) return <Text style={styles.body}>由智能体所有者管理调用权限。当前范围为{options.find(x=>x.id===initial)?.name}。</Text>;
  const people=base.people.filter(p=>p.user!==base.owner && (p.role!=='guest' || selected.includes(p.user)));
  const changed=mode!==initial || (mode==='selected' && !same([...selected].sort(),base.targets.filter(t=>t.type==='member').map(t=>t.id).sort()));
  return <View style={styles.form}>
    <Choice label="调用范围" value={mode} items={options} onChange={v=>{setMode(v as Selection);setConfirm(false);}} disabled={busy}/>
    {mode==='selected' && <><Text style={styles.label}>允许调用的成员</Text>
      {people.map(p=><Button key={p.id} secondary title={(selected.includes(p.user)?'已选 · ':'选择 · ')+p.name} disabled={busy}
        onPress={()=>{setConfirm(false);setSelected(selected.includes(p.user)?selected.filter(v=>v!==p.user):[...selected,p.user]);}}/>)}
      {!!teams.length && <Text style={styles.body}>保留现有的 {teams.length} 个团队授权。</Text>}
    </>}
    {confirm ? <><Text style={styles.body}>确认将 {agent.name} 的调用范围设为{options.find(x=>x.id===mode)?.name}？</Text>
      <Button title="确认调用范围" disabled={busy} onPress={()=>run(async live=>{await saveAccess(scope,base,mode,selected,live);return '已读回新的调用范围。';})}/>
      <Button secondary title="取消修改授权" disabled={busy} onPress={()=>setConfirm(false)}/></> :
      <Button title="更改调用授权" disabled={busy || !changed || (mode==='selected' && !selected.length && !teams.length)} onPress={()=>setConfirm(true)}/>}
  </View>;
}
export function AgentArguments({scope,agent,busy,run}:Props) {
  const {styles}=useContext(ThemeContext),[base]=useState(agent),[args,set]=useState(base.args);
  return <View style={styles.form}><Text style={styles.rowCaption}>每项作为一个启动参数交给已绑定的运行设备。</Text>
    {args.map((v,i)=><View key={i} style={styles.field}><Field label={'启动参数 '+(i+1)} value={v}
      set={value=>set(args.map((a,n)=>n===i?value:a))} editable={!busy}/>
      <Button title={'移除参数 '+(i+1)} secondary disabled={busy} onPress={()=>set(args.filter((_,n)=>n!==i))}/></View>)}
    <Button title="添加启动参数" secondary disabled={busy} onPress={()=>set([...args,''])}/>
    <Button title="保存启动参数" disabled={busy || !agent.runtime || same(base.args,args) || args.some(v=>!v.trim())} onPress={()=>run(async live=>{
      await saveArgs(scope,base,args,live);return '已读回设备启动参数。';})}/>
  </View>;
}
const digest=(value:string)=>digestStringAsync(CryptoDigestAlgorithm.SHA256,value);
export function AgentEnvironment({scope,agent,busy,run}:Props) {
  const {styles}=useContext(ThemeContext);
  const [keys,setKeys]=useState<EnvKeys>(),[selected,select]=useState<string>(),[key,setKey]=useState(''),[value,setValue]=useState('');
  const [loading,setLoading]=useState(false),[error,setError]=useState(false);
  async function open() {
    setLoading(true);setError(false);
    try {const result=await envKeys(scope,agent.id,digest);if(AppState.currentState==='active') setKeys(result);}
    catch {setError(true);} finally {setLoading(false);}
  }
  function edit(name:string) {select(name);setKey(name);setValue('');}
  function apply(remove:boolean) {
    if (!keys) return;
    run(async live=>{await changeEnv(scope,agent.id,keys,key,remove?undefined:value,digest,live);
      return remove?'已删除环境变量并核对。':'已保存环境变量并核对。';});
  }
  return <View style={styles.form}><Text style={styles.body}>已配置 {agent.envCount} 项环境变量。服务会记录访问。</Text>
    {!keys ? <Button title="查看变量名称" disabled={loading || busy} secondary onPress={()=>void open()}/> : <>
      {keys.map(x=><Button title={x.name} key={x.name} secondary disabled={busy} onPress={()=>edit(x.name)}/>)}
      <Button title="添加环境变量" secondary disabled={busy} onPress={()=>edit('')}/>
      {selected!==undefined && <><Field label="变量名" value={key} set={setKey} editable={!busy && !selected}/>
        <Field label={selected?'替换变量值':'变量值'} value={value} set={setValue} secret editable={!busy}/>
        <Button title="保存环境变量" disabled={busy || !key || (!selected && keys.some(x=>x.name===key))} onPress={()=>apply(false)}/>
        {!!selected && <ConfirmAction title="删除变量" prompt={'删除 '+key+'？'} disabled={busy} run={()=>apply(true)}/>}</>}
    </>}
    {error && <Text style={styles.notice}>无法读取环境变量。请重新检查访问权限。</Text>}
  </View>;
}
