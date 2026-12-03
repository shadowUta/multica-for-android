import {useCallback,useContext,useImperativeHandle,useMemo,useState,type Ref} from 'react';
import {ScrollView,View} from 'react-native';
import Blocks from 'lucide-react-native/icons/blocks';
import ClipboardCheck from 'lucide-react-native/icons/clipboard-check';
import Settings2 from 'lucide-react-native/icons/settings-2';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import Puzzle from 'lucide-react-native/icons/puzzle';
import {ActionTile,TileGrid} from './ActionTiles';
import type {AdminScope} from './administrationApi';
import {isAdmin} from './administrationApi';
import {ConnectedAppDetail,ConnectedAppStore} from './ConnectedAppStore';
import {ConnectedAppRequests} from './ConnectedAppRequests';
import {integrationRole} from './connectedApps';
import {channelNames,type Channel} from './messagingChannels';
import {ChannelDetail} from './MessagingChannelPanel';
import {WorkspacePluginPanel} from './WorkspacePluginPanel';
import {Button,ReadStatus,ThemeContext} from './controls';
import {useForegroundRead} from './useForegroundRead';

type Page={kind:'store'|'settings'|'requests'|'channels'|'plugins'}|{kind:'app';slug:string;name:string}|{kind:'channel';channel:Channel};
type Props=AdminScope&{origin?:string;invalidation:number;onBack:()=>void;onBusy?:(busy:boolean)=>void;ref?:Ref<{back:()=>boolean}>};
export function WorkspaceIntegrations(props:Props) {
  return <Integrations key={JSON.stringify([props.origin,props.workspace.id,props.workspace.slug,props.userId])} {...props}/>;
}
function Integrations({workspace,connection,userId,invalidation,onBack,onBusy,ref}:Props) {
  const {styles}=useContext(ThemeContext);
  const scope=useMemo(()=>({workspace,connection,userId}),[workspace,connection,userId]);
  const role=useForegroundRead(useCallback(()=>integrationRole(scope),[scope]),25_000,invalidation);
  const [pages,setPages]=useState<Page[]>([]);
  const [busy,setBusy]=useState(false);
  const report=useCallback((value:boolean)=>{setBusy(value);onBusy?.(value);},[onBusy]);
  const top=pages.at(-1);
  function back() {
    if(busy)return true;
    if(!pages.length)return false;
    setPages(v=>v.slice(0,-1));return true;
  }
  const open=(p:Page)=>setPages(v=>[...v,p]);
  useImperativeHandle(ref,()=>({back}));
  const panel={scope,invalidation,onBusy:report};
  return <ScrollView key={top?.kind??'home'} style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent,styles.widePane]}
    keyboardShouldPersistTaps="handled"><View style={styles.form}>
      <Button secondary title={top?'返回上一级':'返回管理'} disabled={busy} onPress={()=>{if(!back())onBack();}}/>
      <ReadStatus heading="应用与外部集成" label="工作区权限" {...role} onRefresh={()=>void role.refresh()}/>
      {role.data&&<>
        {!top&&<TileGrid><ActionTile icon={Blocks} title="应用商店" caption="团队账号、我的账号与智能体授权" onPress={()=>open({kind:'store'})}/>
          <ActionTile icon={ClipboardCheck} title="应用审批" caption="审批请求与处理记录" onPress={()=>open({kind:'requests'})}/>
          <ActionTile icon={MessagesSquare} title="聊天渠道" caption="机器人、扫码授权与身份绑定" onPress={()=>open({kind:'channels'})}/>
          <ActionTile icon={Puzzle} title="工作区插件" caption="发布版本、安装权限与配置" onPress={()=>open({kind:'plugins'})}/>
          {isAdmin(role.data)&&<ActionTile icon={Settings2} title="应用目录设置" caption="工作区可用的应用" onPress={()=>open({kind:'settings'})}/>}
        </TileGrid>}
        {(top?.kind==='store'||top?.kind==='settings'&&isAdmin(role.data))&&<ConnectedAppStore {...panel} settings={top.kind==='settings'}
          onApp={(slug,name)=>open({kind:'app',slug,name})}/>}
        {top?.kind==='requests'&&<ConnectedAppRequests {...panel}/>}
        {top?.kind==='app'&&<ConnectedAppDetail {...panel} slug={top.slug} name={top.name}/>}
        {top?.kind==='channels'&&<TileGrid>{(Object.keys(channelNames) as Channel[]).map(k=><ActionTile key={k} icon={MessagesSquare}
          title={channelNames[k]} onPress={()=>open({kind:'channel',channel:k})}/>)}</TileGrid>}
      </>}
      {top?.kind==='channel'&&role.retained&&!role.error&&<View style={!role.data?{display:'none'}:undefined}>
        <ChannelDetail key={top.channel} {...panel} channel={top.channel}/></View>}
      {top?.kind==='plugins'&&role.retained&&!role.error&&<View style={!role.data?{display:'none'}:undefined}>
        <WorkspacePluginPanel {...panel}/></View>}
    </View></ScrollView>;
}
