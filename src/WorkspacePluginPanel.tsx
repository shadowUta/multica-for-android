import {useCallback,useContext,useEffect,useState} from 'react';
import {AppState,View} from 'react-native';
import {ConfirmAction,Field} from './AdminForm';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {displayTime} from './MessageMetadata';
import {PluginPackages} from './PluginPackages';
import {useForegroundRead} from './useForegroundRead';
import {approvePluginTools,changePlugin,configurePlugin,pluginActivity,pluginCredentials,pluginMcpTools,pluginsAvailable,workspacePluginList,type WorkspacePlugin} from './workspacePlugins';
import {WriteNotice} from './WorkspaceWrite';

export function WorkspacePluginPanel(props:IntegrationPanelProps) {
  const {scope,invalidation}=props;
  const {styles}=useContext(ThemeContext);
  const info=useForegroundRead(useCallback(async()=>{
    if(!await pluginsAvailable(scope))return {available:false as const};
    return {available:true as const,...await workspacePluginList(scope)};
  },[scope]),25_000,invalidation);
  const [chosen,setChosen]=useState('');
  const [packages,setPackages]=useState(false);
  const data=info.data?.available?info.data:undefined;
  const selected=data?.items.find(i=>i.id===chosen);
  const refresh=useCallback(()=>{void info.refresh();},[info.refresh]);
  const holdPackages=packages&&info.retained?.available&&info.retained.admin&&!info.error;
  return <View style={styles.form}><ReadStatus heading="工作区插件" {...info} label="已安装插件" onRefresh={refresh}/>
    {info.data?.available===false&&<EmptyState>此部署未开启插件功能。</EmptyState>}
    {data&&<>{data.admin&&<Button title={packages?'返回已安装插件':'管理插件包'} secondary onPress={()=>{setPackages(!packages);setChosen('');}}/>}
      {!packages&&(selected?<><Button title="返回插件列表" secondary onPress={()=>setChosen('')}/>
        <PluginDetails key={selected.id+selected.versionId} {...props} item={selected} admin={data.admin} onChanged={refresh}/></>:
        <>{!data.items.length&&<EmptyState>尚未安装插件。</EmptyState>}{data.items.map(p=><Button title={p.name+' · '+p.version+' · '+(p.enabled?'已启用':'已停用')}
          key={p.id} secondary onPress={()=>setChosen(p.id)}/>)}</>)}
    </>}
    {holdPackages&&<View style={data?undefined:{display:'none'}}><PluginPackages {...props} onChanged={refresh}/></View>}
  </View>;
}
type DetailProps=IntegrationPanelProps&{item:WorkspacePlugin;admin:boolean;onChanged:()=>void};
function PluginDetails({scope,item,admin,invalidation,onBusy,onChanged}:DetailProps) {
  const {styles}=useContext(ThemeContext);
  const action=useIntegrationAction(item.id,onBusy);
  const [edit,setEdit]=useState(false);
  const [values,setValues]=useState<Record<string,unknown>>({});
  const [oneTime,setOneTime]=useState<{token:string;secret:string}>();
  const [sub,setSub]=useState('');
  useEffect(()=>{
    const listener=AppState.addEventListener('change',s=>{if(s!=='active'){setValues({});setOneTime(undefined);setEdit(false);}});
    return ()=>listener.remove();
  },[]);
  const refresh=useCallback(async()=>{onChanged();},[onChanged]);
  const config=(key:string,value:unknown)=>setValues({...values,[key]:value});
  return <View style={styles.form}><Text style={styles.rowTitle}>{item.name} · {item.version}</Text>
    {!!item.description&&<Text style={styles.body}>{item.description}</Text>}
    <Text style={styles.body}>已授权 · {item.scopes.length?item.scopes.join('、'):'无'}</Text>
    {!!item.surfaces.length&&<Text style={styles.rowCaption}>界面 · {item.surfaces.join('、')}</Text>}
    {!!item.resources.length&&<Text style={styles.rowCaption}>资源 · {item.resources.join('、')}</Text>}
    {admin&&<>
      {item.enabled?<ConfirmAction title="停用插件" prompt={'停止「'+item.name+'」的插件调用？'} disabled={action.busy}
        run={()=>void action.run(async live=>{await changePlugin(scope,item,'disable',live);return '插件已停用。';},refresh)}/>:
        <Button title="启用插件" disabled={action.busy} onPress={()=>void action.run(async live=>{await changePlugin(scope,item,'enable',live);return '插件已启用。';},refresh)}/>}
      {!!item.fields.length&&<View style={styles.detailSection}>
        <Text style={styles.rowTitle}>配置</Text>
        {!edit?<Button secondary title="编辑插件配置" onPress={()=>{setValues({});setEdit(true);}}/>:<>
          {item.fields.map(f=>{
            const val=Object.hasOwn(values,f.key)?values[f.key]:item.config[f.key];
            return <View key={f.key} style={styles.field}>
              {f.type==='bool'||f.type==='enum'?<><Text style={styles.label}>{f.label}</Text><View style={styles.actions}>
                {(f.type==='bool'?[true,false]:f.options).map(v=><Button key={String(v)} secondary={v!==val}
                  title={typeof v==='boolean'?(v?'开启':'关闭'):v} onPress={()=>config(f.key,v)}/>)}</View></>:
                <Field label={f.label+(f.type==='secret'&&item.secrets.includes(f.key)?'（已配置，留空保留）':'')} value={val==null?'':String(val)}
                  secret={f.type==='secret'} multiline={f.multiline&&f.type!=='secret'} set={v=>config(f.key,v)}/>}
              {!!f.description&&<Text style={styles.rowCaption}>{f.description}</Text>}
            </View>;
          })}
          <Button title="保存配置" disabled={!Object.keys(values).length||action.busy} onPress={()=>void action.run(async live=>{
            const payload:Record<string,unknown>={};
            for(const f of item.fields){if(!Object.hasOwn(values,f.key))continue;const v=values[f.key];
              if(f.type==='secret'&&v==='')continue;payload[f.key]=f.type==='number'&&v!==''?Number(v):v;}
            await configurePlugin(scope,item,payload,live);if(live()){setValues({});setEdit(false);}return '配置已保存。';
          },refresh)}/><Button secondary title="取消编辑" onPress={()=>{setEdit(false);setValues({});}}/>
        </>}
      </View>}
      <View style={styles.detailSection}><Text style={styles.rowTitle}>插件凭据</Text>
        <ConfirmAction title="生成新凭据" prompt="新令牌和签名密钥仅显示这一次，原凭据将失效。" disabled={action.busy}
          run={()=>void action.run(async live=>{const r=await pluginCredentials(scope,item,false,live);if(live())setOneTime(r);return '已生成凭据。';})}/>
        {oneTime&&<><Text selectable style={styles.body}>令牌 · {oneTime.token}</Text><Text selectable style={styles.body}>签名密钥 · {oneTime.secret}</Text>
          <Button secondary title="已保存，隐藏凭据" onPress={()=>setOneTime(undefined)}/></>}
        <ConfirmAction title="撤销插件凭据" prompt="使用现有令牌的调用将失去授权。" disabled={action.busy}
          run={()=>void action.run(async live=>{await pluginCredentials(scope,item,true,live);if(live())setOneTime(undefined);return '插件凭据已撤销。';})}/>
      </View>
      <Button secondary title="调用记录" onPress={()=>setSub('activity')}/>
      {item.hooks.filter(h=>h.transport==='mcp').map(h=><Button key={h.key} secondary title={h.name+' · 工具授权'} onPress={()=>setSub(h.key)}/>)}
      {sub==='activity'?<PluginHistory {...{scope,item,invalidation}}/>:sub&&<ToolGrants {...{scope,item,invalidation,onBusy}} hook={sub} onChanged={onChanged}/>}
      <ConfirmAction title="卸载插件" prompt={'从此工作区卸载「'+item.name+'」，移除安装配置和授权？已发布的版本将保留。'} disabled={action.busy}
        run={()=>void action.run(async live=>{await changePlugin(scope,item,'uninstall',live);return '已卸载插件。';},refresh)}/>
    </>}<WriteNotice text={action.notice}/></View>;
}
function PluginHistory({scope,item,invalidation}:Pick<DetailProps,'scope'|'item'|'invalidation'>) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>pluginActivity(scope,item),[scope,item]),30_000,invalidation);
  return <View style={styles.form}><ReadStatus {...read} label="调用记录" onRefresh={()=>void read.refresh()}/>
    {read.data?.map(x=><Text style={styles.body} key={x.id}>{x.hook} · {x.status} · {displayTime(x.at)}</Text>)}
    {read.data?.length===0&&<EmptyState>暂无调用记录。</EmptyState>}</View>;
}
function ToolGrants({scope,item,invalidation,onBusy,hook,onChanged}:Omit<DetailProps,'admin'>&{hook:string}) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>pluginMcpTools(scope,item,hook),[scope,item,hook]),35_000,invalidation);
  const action=useIntegrationAction(hook,onBusy);
  const [selection,setSelection]=useState<{seen:NonNullable<typeof read.data>;names:string[]}>();
  return <View style={styles.detailSection}><ReadStatus {...read} label="插件工具" onRefresh={()=>void read.refresh()}/>
    {read.data&&<>{read.data.map(t=><View key={t.name} style={styles.field}><Text style={styles.rowTitle}>{t.name}</Text>
      <Text style={styles.rowCaption}>{t.approved?'已授权':'未授权'}{t.drifted?' · 工具定义已变化':''}</Text><Text style={styles.body}>{t.description}</Text>
      {selection&&<Button secondary title={selection.names.includes(t.name)?'移出授权清单':'加入授权清单'} onPress={()=>setSelection({...selection,
        names:selection.names.includes(t.name)?selection.names.filter(n=>n!==t.name):[...selection.names,t.name]})}/>}</View>)}
      {!read.data.length&&<EmptyState>此插件没有可发现的工具。</EmptyState>}
      {selection?<><Text style={styles.body}>保存后仅授权选中的 {selection.names.length} 个工具。</Text>
        <Button title="确认工具授权" disabled={action.busy} onPress={()=>void action.run(async live=>{
          await approvePluginTools(scope,item,hook,selection.seen,selection.names,live);if(live()){setSelection(undefined);onChanged();}return '工具授权已更新。';
        },read.refresh)}/><Button secondary title="取消" onPress={()=>setSelection(undefined)}/></>:
        <Button secondary title="编辑授权清单" onPress={()=>setSelection({seen:read.data!,names:read.data!.filter(t=>t.approved&&!t.drifted).map(t=>t.name)})}/>}</>}
    <WriteNotice text={action.notice}/></View>;
}
