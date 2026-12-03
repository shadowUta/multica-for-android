import { useCallback,useContext,useState } from 'react';
import { View } from 'react-native';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { Field } from './AdminForm';
import { Choice } from './DefinitionEditor';
import { type Run } from './AgentDeploymentForms';
import { same, type AgentManagement, type ManagerScope } from './agentManagementApi';
import { openClawConfig, qoderCatalog, qoderConfig, saveOpenClaw, saveQoder, type ClawDraft, type QoderDraft } from './agentProviderConfig';
import { useForegroundRead } from './useForegroundRead';
type Props={scope:ManagerScope;agent:AgentManagement;invalidation:number;busy:boolean;run:Run};
export function AgentProviderPanel(p:Props) {
  return p.agent.provider==='openclaw'?<OpenClaw {...p}/>:<Qoder {...p}/>;
}
function OpenClaw(p:Props) {
  const read=useCallback(()=>openClawConfig(p.scope,p.agent.id),[p.scope,p.agent.id]),snapshot=useForegroundRead(read,30_000,p.invalidation);
  return <><ReadStatus {...snapshot} label="OpenClaw 运行配置" onRefresh={()=>void snapshot.refresh()}/>
    {snapshot.data && <ClawForm {...p} initial={snapshot.data}/>}</>;
}
function ClawForm({scope,agent,busy,run,initial}:Props&{initial:Awaited<ReturnType<typeof openClawConfig>>}) {
  const {styles}=useContext(ThemeContext),[base]=useState(initial),[draft,set]=useState<ClawDraft>(base),[token,setToken]=useState<string>();
  const change=(fields:Partial<ClawDraft>)=>set({...draft,...fields});
  const valid=!draft.port || (/^\d+$/.test(draft.port) && Number(draft.port)>0 && Number(draft.port)<=65535);
  return <View style={styles.form}>
    <Choice label="OpenClaw 路由" value={draft.mode} items={[{id:'local',name:'本地'},{id:'gateway',name:'网关'}]}
      disabled={busy} onChange={id=>change({mode:id as ClawDraft['mode']})}/>
    <Field label="底层模型覆盖" value={draft.model} set={model=>change({model})} editable={!busy}/>
    <Text style={styles.rowCaption}>填写已有提供商的模型标识，留空沿用所选 OpenClaw 智能体的模型。此配置在下次领取任务时生效。</Text>
    {draft.mode==='gateway' && <>
      <Field label="网关主机" value={draft.host} set={host=>change({host})} editable={!busy}/>
      <Field label="网关端口" value={draft.port} set={port=>change({port})} editable={!busy}/>
      {!valid && <Text style={styles.notice}>端口范围为 1 到 65535。</Text>}
      <Choice label="网关 TLS" value={draft.tls?'on':'off'} items={[{id:'off',name:'关闭'},{id:'on',name:'开启'}]}
        disabled={busy} onChange={id=>change({tls:id==='on'})}/>
      {base.hasToken && <Text style={styles.rowCaption}>{token===undefined?'将保留已保存的网关令牌。':token?'将替换网关令牌。':'将清除已保存的网关令牌。'}</Text>}
      <Field label="新的网关令牌" secret value={token??''} set={v=>setToken(v || undefined)} editable={!busy}/>
      {base.hasToken && <Button secondary title={token===''?'保留已有令牌':'清除网关令牌'} disabled={busy} onPress={()=>setToken(token===''?undefined:'')}/>}
    </>}
    {base.mode==='gateway' && draft.mode==='local' && <Text style={styles.notice}>切换为本地路由后会清除网关连接设置。</Text>}
    <Button title="保存 OpenClaw 配置" disabled={busy || (draft.mode==='gateway' && !valid) || (same(base,draft) && token===undefined)}
      onPress={()=>run(async live=>{await saveOpenClaw(scope,agent.id,base,draft,token,live);return '已核对 OpenClaw 路由与底层模型。';})}/>
  </View>;
}
function Qoder(p:Props) {
  const read=useCallback(()=>qoderConfig(p.scope,p.agent.id),[p.scope,p.agent.id]),snapshot=useForegroundRead(read,30_000,p.invalidation);
  return <><ReadStatus {...snapshot} label="Qoder 部署" onRefresh={()=>void snapshot.refresh()}/>
    {snapshot.data && <QoderForm {...p} initial={snapshot.data}/>}</>;
}
function QoderForm({scope,agent,busy,run,invalidation,initial}:Props&{initial:Awaited<ReturnType<typeof qoderConfig>>}) {
  const {styles}=useContext(ThemeContext),[base]=useState(initial),[v,set]=useState<QoderDraft>(base);
  const read=useCallback(()=>qoderCatalog(scope),[scope]),catalog=useForegroundRead(read,60_000,invalidation);
  const items=(catalog.data??[]).slice();
  if(base.identity && !items.some(x=>x.id===base.identity)) items.unshift({id:base.identity,name:base.identity+' · 当前配置'});
  return <View style={styles.form}><ReadStatus {...catalog} label="云端智能体目录" onRefresh={()=>void catalog.refresh()}/>
    <Choice label="Qoder 云端智能体" disabled={busy || !catalog.data?.length} items={items} value={v.identity} onChange={identity=>set({...v,identity})}/>
    <Field label="默认 GitHub 仓库" value={v.url} set={url=>set({...v,url})} editable={!busy}/>
    <Field label="默认分支" value={v.ref} set={ref=>set({...v,ref})} editable={!busy && !!v.url.trim()}/>
    <Button title="保存 Qoder 配置" disabled={busy || !v.identity || same(base,v)}
      onPress={()=>run(async live=>{await saveQoder(scope,agent.id,base,v,live);return '已核对 Qoder 云端智能体与默认仓库。';})}/>
  </View>;
}
