import {useCallback,useContext,useEffect,useState} from 'react';
import {AppState,View} from 'react-native';
import {ConfirmAction,Field} from './AdminForm';
import {ChannelScan} from './ChannelScan';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {channelFields,channelNames,dingTalkGroups,disconnectChannel,forgetDingTalkGroup,readChannel,redeemChannelIdentity,registerChannel,
  type Channel,type ChannelInstallation} from './messagingChannels';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

export function ChannelDetail({scope,invalidation,onBusy,channel}:IntegrationPanelProps&{channel:Channel}) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>readChannel(scope,channel),[scope,channel]),30_000,invalidation);
  const data=read.data;
  const action=useIntegrationAction(channel,onBusy);
  const [agent,setAgent]=useState('');
  const [fields,setFields]=useState<Record<string,string>>({});
  const [identity,setIdentity]=useState<string>();
  const [group,setGroup]=useState<ChannelInstallation>();
  const [scan,setScan]=useState(false);
  const refresh=useCallback(()=>{void read.refresh();},[read.refresh]);
  const canConnect=!!data?.install&&!!data.agents.some(a=>a.id===agent&&a.editable);
  useEffect(()=>{
    const hidden=AppState.addEventListener('change',s=>{if(s!=='active'){setFields({});setIdentity(undefined);}});
    if(read.error){setFields({});setIdentity(undefined);setAgent('');setScan(false);setGroup(undefined);}
    return ()=>hidden.remove();
  },[read.error]);
  const choose=(id:string)=>{setAgent(id);setFields({});setScan(false);setIdentity(undefined);};
  const listed=group&&data?.installations.find(i=>i.id===group.id&&i.agent===group.agent);
  return <View style={styles.form}><ReadStatus {...read} heading={channelNames[channel]} label="渠道连接" onRefresh={refresh}/>
    {data&&<>
      {!data.configured&&<EmptyState>当前部署尚未配置此渠道。</EmptyState>}
      {data.configured&&data.installations.length===0&&<EmptyState>尚未连接机器人。</EmptyState>}
      {data.installations.map(i=>{
        const bot=data.agents.find(a=>a.id===i.agent);
        return <View key={i.id} style={styles.detailSection}><Text style={styles.rowTitle}>{bot?.name||'已移除的智能体'}</Text>
          <Text style={styles.rowCaption}>{[i.name,i.region==='lark'?'Lark':i.region==='feishu'?'飞书':'',i.status==='active'?'已连接':i.status].filter(Boolean).join(' · ')}</Text>
          {channel==='dingtalk'&&<Button secondary title="群组记录" onPress={()=>setGroup(i)}/>}
          {i.status==='active'&&(data.admin||bot?.editable)&&<ConfirmAction title="断开渠道" prompt={'断开 '+channelNames[channel]+' 与 '+(bot?.name||'此智能体')+' 的连接？'}
            disabled={action.busy} run={()=>void action.run(async live=>{await disconnectChannel(scope,channel,i,live);return '渠道已断开。';},read.refresh)}/>}
        </View>;
      })}
      {channel==='dingtalk'&&listed&&<GroupHistory scope={scope} invalidation={invalidation} entry={listed} onBusy={onBusy}
        editable={data.admin||!!data.agents.find(a=>a.id===listed.agent)?.editable}/>}
      {data.install&&data.agents.some(a=>a.editable)&&<><Text style={styles.label}>连接到智能体</Text><View style={styles.actions}>
        {data.agents.filter(a=>a.editable).map(a=><Button key={a.id} secondary={a.id!==agent} title={(a.id===agent?'已选 · ':'')+a.name}
          disabled={action.busy} onPress={()=>choose(a.id)}/>)}</View></>}
      {canConnect&&<View style={styles.form}>
        {channelFields[channel]&&(!scan||channel!=='wecom')&&<>
          {channelFields[channel]!.map(f=><Field key={f.key} label={f.name} secret={f.secret} editable={!action.busy}
            value={fields[f.key]||''} set={v=>setFields({...fields,[f.key]:v})}/>)}
          <Button title="连接机器人" disabled={action.busy||channelFields[channel]!.some(f=>!f.optional&&!fields[f.key]?.trim())}
            onPress={()=>void action.run(async live=>{const input={...fields};setFields({});await registerChannel(scope,channel,agent,input,live);
              if(live())choose('');return '机器人已连接。';},read.refresh)}/></>}
        {channel==='wecom'&&data.scan&&<Button secondary title={scan?'使用机器人凭据':'改用扫码连接'} onPress={()=>{setFields({});setScan(!scan);}}/>}
      </View>}
      {data.configured&&channel!=='weixin'&&<View style={styles.detailSection}>
        {identity===undefined?<Button secondary title="绑定我的渠道身份" onPress={()=>setIdentity('')}/>:<>
          <Field label="机器人提供的绑定码" secret value={identity} set={setIdentity}/>
          <Button title="确认绑定我的账号" disabled={!identity.trim()||action.busy} onPress={()=>void action.run(async live=>{
            const code=identity;setIdentity(undefined);const result=await redeemChannelIdentity(scope,channel,code,live);
            return result.inWorkspace?'渠道身份已绑定。':'渠道身份已绑定至发放绑定码的工作区。';
          })}/><Button secondary title="取消" onPress={()=>setIdentity(undefined)}/></>}
      </View>}
    </>}
    {agent&&(channel==='lark'||channel==='weixin'||channel==='wecom'&&scan)&&<ChannelScan key={agent+channel} kind={channel} scope={scope}
      invalidation={invalidation} onBusy={onBusy} agent={agent} active={canConnect} onFinished={refresh}/>}
    <WriteNotice text={action.notice}/></View>;
}
function GroupHistory({scope,entry,invalidation,onBusy,editable}:IntegrationPanelProps&{entry:ChannelInstallation;editable:boolean}) {
  const {styles}=useContext(ThemeContext);
  const [inactive,setInactive]=useState(false),[pages,setPages]=useState([0]);
  const offset=pages[pages.length-1];
  const read=useForegroundRead(useCallback(()=>dingTalkGroups(scope,entry.id,inactive,offset),[scope,entry.id,inactive,offset]),30_000,invalidation);
  const action=useIntegrationAction(entry.id,onBusy);
  return <View style={styles.detailSection}><ReadStatus heading="钉钉群组" {...read} onRefresh={()=>void read.refresh()}/>
    <Button secondary title={inactive?'查看活跃群组':'查看不活跃群组'} onPress={()=>{setInactive(!inactive);setPages([0]);}}/>
    {read.data&&<>{!read.data.available?<EmptyState>此服务未开放群组发现。</EmptyState>:read.data.groups.length===0?<EmptyState>没有对应的群组记录。</EmptyState>:
      read.data.groups.map(g=><View key={g.id} style={styles.field}><Text style={styles.body}>{g.name||'未命名群'}</Text>
        {editable&&<ConfirmAction title="清除群组记录" prompt="从此机器人的群组记录中移除？" disabled={action.busy} run={()=>void action.run(async live=>{
          await forgetDingTalkGroup(scope,entry,g.id,inactive,offset,live);return '群组记录已清除。';
        },read.refresh)}/>}</View>)}
      <View style={styles.actions}>{pages.length>1&&<Button secondary title="上一页群组" onPress={()=>setPages(p=>p.slice(0,-1))}/>}
        {read.data.next!==undefined&&<Button secondary title="下一页群组" onPress={()=>setPages([...pages,read.data!.next!])}/>}</View></>}
    <WriteNotice text={action.notice}/></View>;
}
