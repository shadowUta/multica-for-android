import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {View} from 'react-native';
import {ConfirmAction,Field} from './AdminForm';
import {discardAttachment,pickAttachment} from './attachmentSelection';
import {AuthError,type PickedAttachment} from './auth';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {displayTime} from './MessageMetadata';
import {useForegroundRead} from './useForegroundRead';
import {deletePluginPackage,installPlugin,previewPlugin,publishedPackages,publishLocalPlugin,publishPluginZip,type PluginConsent} from './workspacePlugins';
import {WriteNotice} from './WorkspaceWrite';

export function PluginPackages({scope,invalidation,onBusy,onChanged}:IntegrationPanelProps&{onChanged:()=>void}) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>publishedPackages(scope),[scope]),30_000,invalidation);
  const action=useIntegrationAction(scope.workspace.id,onBusy);
  const [consent,setConsent]=useState<PluginConsent>();
  const [file,setFile]=useState<PickedAttachment>();
  const selected=useRef<PickedAttachment|undefined>(undefined);
  const transfer=useRef<AbortController|undefined>(undefined);
  const [local,setLocal]=useState<string>();
  const discard=()=>{if(selected.current)discardAttachment(selected.current);selected.current=undefined;setFile(undefined);};
  useEffect(()=>()=>{transfer.current?.abort();if(selected.current)discardAttachment(selected.current);},[]);
  useEffect(()=>{if(read.error){transfer.current?.abort();discard();setConsent(undefined);}},[read.error]);
  const pick=()=>void action.run(async ()=>{
    const controller=new AbortController();transfer.current=controller;
    try{
      const next=await pickAttachment(controller.signal);
      if(!next)return '';
      // Android may deliver the picker result just before the app's foreground event.
      // The scoped controller is cancelled on unmount or access loss.
      if(controller.signal.aborted){discardAttachment(next);throw new AuthError('sessionChange');}
      if(next.size<=0||next.size>2*1024*1024){discardAttachment(next);throw new AuthError('request');}
      discard();selected.current=next;setFile(next);return '';
    }finally{if(transfer.current===controller)transfer.current=undefined;}
  });
  const refresh=async()=>{onChanged();await read.refresh();};
  return <View style={styles.form}><ReadStatus {...read} heading="插件包" label="已发布版本" onRefresh={()=>void read.refresh()}/>
    {read.data&&<>
      {scope.connection.uploadPluginBundle&&<View style={styles.detailSection}>
        <Text style={styles.label}>从 Android 文件发布</Text>
        <Text style={styles.rowCaption}>选择含有 multica.plugin.json 的 ZIP 包，最大 2 MiB。</Text>
        {file?<><Text style={styles.body}>{file.name} · {Math.ceil(file.size/1024)} KiB</Text>
          <Button title="确认发布 ZIP 版本" disabled={action.busy} onPress={()=>void action.run(async live=>{
            const controller=new AbortController();transfer.current=controller;
            try{const result=await publishPluginZip(scope,file,live,controller.signal);return '已发布「'+result.name+'」。';}
            finally{if(transfer.current===controller)transfer.current=undefined;discard();}
          },refresh)}/><Button secondary title="取消选择" disabled={action.busy} onPress={discard}/></>:
          <Button secondary title="选择插件 ZIP" disabled={action.busy} onPress={pick}/>}
      </View>}
      {local===undefined?<Button title="从服务端目录发布" secondary disabled={action.busy} onPress={()=>setLocal('')}/>:
        <View style={styles.field}><Field label="服务端插件目录名" value={local} set={setLocal}/>
          <Text style={styles.rowCaption}>目录须位于此部署配置的 MULTICA_PLUGIN_DIR 下。</Text>
          <Button title="确认从目录发布" disabled={!local.trim()||action.busy} onPress={()=>void action.run(async live=>{
            const result=await publishLocalPlugin(scope,local,live);if(live())setLocal(undefined);return '已发布「'+result.name+'」。';
          },refresh)}/><Button secondary title="取消" onPress={()=>setLocal(undefined)}/></View>}
      {!read.data.length&&<EmptyState>工作区内尚无已发布的插件包。</EmptyState>}
      {read.data.map(p=><View key={p.id} style={styles.detailSection}>
        <Text style={styles.rowTitle}>{p.name}</Text><Text style={styles.rowCaption}>{p.key}</Text>
        {p.versions.map(v=><View key={v.id} style={styles.field}>
          <Text style={styles.label}>{v.version}{v.installed?' · 当前安装':''}</Text>
          <Text style={styles.rowCaption}>{Math.ceil(v.bytes/1024)} KiB · {displayTime(v.at)}</Text>
          {!v.installed&&<Button secondary title="预览版本与权限" accessibilityLabel={'预览 '+p.name+' '+v.version} disabled={action.busy} onPress={()=>void action.run(async live=>{
            const review=await previewPlugin(scope,v.id,live);if(live())setConsent(review);return '';
          })}/>}
          {consent?.id===v.id&&!v.installed&&<View style={styles.detailSection}>
            <Text style={styles.rowTitle}>{consent.installed?'升级':'安装'}「{consent.name}」{consent.version}</Text>
            {!!consent.author&&<Text style={styles.rowCaption}>发布者 · {consent.author}</Text>}
            {!!consent.description&&<Text style={styles.body}>{consent.description}</Text>}
            <Text style={styles.body}>声明的权限 · {consent.scopes.length?consent.scopes.join('、'):'无'}</Text>
            {!!consent.added.length&&<Text style={styles.body}>新增权限 · {consent.added.join('、')}</Text>}
            <Text selectable style={styles.rowCaption}>SHA-256 · {consent.digest}</Text>
            <Button title="同意上述权限并安装此版本" disabled={action.busy} onPress={()=>void action.run(async live=>{
              const installed=await installPlugin(scope,consent,live);if(live())setConsent(undefined);return installed.name+' '+installed.version+' 已安装。';
            },refresh)}/><Button secondary title="取消安装" disabled={action.busy} onPress={()=>setConsent(undefined)}/>
          </View>}
        </View>)}
        {!p.versions.some(v=>v.installed)&&<ConfirmAction title="删除插件包" prompt={'永久删除「'+p.name+'」及其 '+p.versions.length+' 个已发布版本？'}
          disabled={action.busy} run={()=>void action.run(async live=>{await deletePluginPackage(scope,p,live);return '插件包已删除。';},refresh)}/>}
      </View>)}
    </>}<WriteNotice text={action.notice}/></View>;
}
