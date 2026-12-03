import {useCallback,useContext,useState} from 'react';
import {Linking,View} from 'react-native';
import {Field} from './AdminForm';
import {AppActivityPanel,AppAgentsPanel,AppRulePanel,AppToolsPanel} from './AppAccessPanels';
import {AuthError,object} from './auth';
import {accountImpact,appCatalog,appsOverview,beginAppConsent,catalogModes,disconnectAppAccount,requestTeamAccount,saveCatalog,
  type AppAccount,type AppScope,type CatalogMode} from './connectedApps';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {useIntegrationAction,type IntegrationPanelProps} from './IntegrationControls';
import {displayTime} from './MessageMetadata';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

type Overview=Awaited<ReturnType<typeof appsOverview>>;
type StoreProps=IntegrationPanelProps&{onApp:(slug:string,name:string)=>void;settings?:boolean};
type Loader={available:true;info:Overview}|{available:false};
async function overview(scope:StoreProps['scope']):Promise<Loader> {
  try{return {available:true,info:await appsOverview(scope)};}
  catch(error){if(error instanceof AuthError && (error.kind==='missing'||error.http?.body&&object(error.http.body).code==='apps_not_configured'))return {available:false};throw error;}
}
export function ConnectedAppStore(props:StoreProps) {
  const {scope,invalidation}=props;
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>overview(scope),[scope]),30_000,invalidation);
  return <View style={styles.form}><ReadStatus {...read} heading="工作区应用" label="已连接账号" onRefresh={()=>void read.refresh()}/>
    {read.data?.available===false&&<EmptyState>此部署尚未开放应用服务。管理员可在服务端配置应用提供商。</EmptyState>}
    {read.data?.available&&<StoreContents {...props} info={read.data.info} refresh={read.refresh}/>}</View>;
}
function StoreContents({scope,invalidation,info,onApp,settings,onBusy,refresh}:StoreProps&{info:Overview;refresh:()=>Promise<unknown>}) {
  const {styles}=useContext(ThemeContext);
  const [query,setQuery]=useState('');
  const [limit,setLimit]=useState(30);
  const read=useForegroundRead(useCallback(()=>appCatalog(scope,!!settings&&info.admin),[scope,settings,info.admin]),60_000,invalidation);
  const [config,setConfig]=useState<{mode:CatalogMode;allowed:string[];base:{mode:CatalogMode;allowed:string[]}}>();
  const action=useIntegrationAction(scope.workspace.id,onBusy);
  const found=read.data?.filter(a=>(a.name+' '+a.slug+' '+a.category).toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const named=(slug:string)=>read.data?.find(a=>a.slug===slug)?.name||slug;
  const configuring=settings&&info.admin;
  return <View style={styles.form}>
    {!configuring&&<>
      {(['team','personal'] as const).map(kind=><View key={kind} style={styles.form}><Text style={styles.rowTitle}>{kind==='team'?'团队账号':'我的账号'}</Text>
        {info[kind].length?info[kind].map(a=><Button key={a.id} secondary title={named(a.slug)+' · '+accountStatus(a.status)} onPress={()=>onApp(a.slug,named(a.slug))}/>):
          <Text style={styles.rowCaption}>尚未连接账号。</Text>}</View>)}
      {!!info.asks.length&&<View style={styles.detailSection}><Text style={styles.rowTitle}>团队账号申请</Text>
        {info.asks.map(a=><Button secondary key={a.slug} title={named(a.slug)+' · '+a.count+' 位申请人'} onPress={()=>onApp(a.slug,named(a.slug))}/>)}</View>}
    </>}
    <ReadStatus {...read} heading={configuring?'目录设置':'应用目录'} label="应用" onRefresh={()=>void read.refresh()}/>
    {configuring&&<><Text style={styles.body}>当前显示 · {catalogModes[info.mode]}</Text>
      {!config?<Button secondary title="修改目录范围" onPress={()=>setConfig({mode:info.mode,allowed:info.allowed,base:{mode:info.mode,allowed:info.allowed}})}/>:
        <><View style={styles.actions}>{(Object.keys(catalogModes) as CatalogMode[]).map(k=><Button key={k} secondary={config.mode!==k}
          title={(config.mode===k?'已选 · ':'')+catalogModes[k]} onPress={()=>setConfig({...config,mode:k})}/>)}</View>
          {config.mode==='custom'&&<Text style={styles.rowCaption}>已选 {config.allowed.length} 个应用，可在下方目录中增减。</Text>}
          <Button title="保存目录设置" disabled={action.busy} onPress={()=>void action.run(async live=>{
            await saveCatalog(scope,config.base,config.mode,config.allowed,live);if(live())setConfig(undefined);return '目录已保存。';
          },async()=>{await Promise.all([read.refresh(),refresh()]);})}/>
          <Button secondary title="取消" disabled={action.busy} onPress={()=>setConfig(undefined)}/></>}</>}
    {found&&<><Field label="搜索应用名称或类别" value={query} set={v=>{setQuery(v);setLimit(30);}}/>
      {found.slice(0,limit).map(a=>configuring&&config?.mode==='custom'?<Button secondary key={a.slug}
        title={(config.allowed.includes(a.slug)?'已选 · ':'')+a.name} onPress={()=>setConfig({...config,allowed:config.allowed.includes(a.slug)?
          config.allowed.filter(v=>v!==a.slug):[...config.allowed,a.slug]})}/>:<Button key={a.slug} secondary
          title={[a.name,a.category,a.curated?'精选':'',configuring&&!a.allowed?'未开放':''].filter(Boolean).join(' · ')}
          onPress={()=>onApp(a.slug,a.name)}/>)}
      {!found.length&&<EmptyState>没有匹配的应用。</EmptyState>}
      {found.length>limit&&<Button secondary title="更多应用" onPress={()=>setLimit(v=>v+30)}/>}</>}
    <WriteNotice text={action.notice}/></View>;
}
const accountStatus=(status:string)=>({active:'已连接',expired:'已到期',revoked:'已撤销'}[status]||status);
const tabs={accounts:'账号',rules:'授权规则',activity:'调用活动',tools:'工具',agents:'智能体授权'};
export function ConnectedAppDetail(props:IntegrationPanelProps&{slug:string;name:string}) {
  const {scope,invalidation,name,slug,onBusy}=props;
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>appsOverview(scope),[scope]),25_000,invalidation);
  const [kind,setKind]=useState<AppScope>('personal');
  const [tab,setTab]=useState<keyof typeof tabs>('accounts');
  const data=read.data;
  const panel={scope,slug,kind,admin:!!data?.admin,invalidation,onBusy};
  return <View style={styles.form}><ReadStatus {...read} label="应用" heading={name} onRefresh={()=>void read.refresh()}/>
    {data&&<>
      <View style={styles.actions}>{(['personal','team'] as const).map(k=><Button key={k} secondary={kind!==k} title={k==='team'?'团队账号':'我的账号'}
        onPress={()=>{setKind(k);if(tab==='activity'&&k==='team'&&!data.admin)setTab('accounts');}}/>)}</View>
      <View style={styles.actions}>{(Object.keys(tabs) as (keyof typeof tabs)[]).filter(k=>k!=='activity'||kind==='personal'||data.admin)
        .map(k=><Button key={k} title={tabs[k]} secondary={k!==tab} onPress={()=>setTab(k)}/>)}</View>
      {tab==='accounts'&&<Accounts key={kind} {...panel} info={data} refresh={read.refresh}/>}
      {tab==='rules'&&<AppRulePanel key={kind} {...panel}/>}
      {tab==='activity'&&<AppActivityPanel key={kind} {...panel}/>}
      {tab==='tools'&&<AppToolsPanel {...panel}/>}
      {tab==='agents'&&<AppAgentsPanel key={kind} {...panel}/>}
    </>}</View>;
}
function Accounts({scope,slug,kind,info,refresh,onBusy}:IntegrationPanelProps&{slug:string;kind:AppScope;info:Overview;refresh:()=>Promise<unknown>}) {
  const {styles}=useContext(ThemeContext);
  const action=useIntegrationAction(slug+kind,onBusy);
  const [removing,setRemoving]=useState<{base:AppAccount;review:Awaited<ReturnType<typeof accountImpact>>}>();
  const list=info[kind].filter(a=>a.slug===slug);
  const ask=info.asks.find(a=>a.slug===slug);
  const canConnect=kind==='personal'||info.admin;
  const connect=()=>void action.run(async live=>{
    const url=await beginAppConsent(scope,slug,kind,live);
    if(live())await Linking.openURL(url);
    return '请在系统浏览器中完成授权，返回后会重新读取账号状态。';
  },refresh);
  return <View style={styles.form}>
    {!list.length&&<EmptyState>{kind==='team'?'尚未连接团队账号。':'尚未连接个人账号。'}</EmptyState>}
    {list.map(a=><View key={a.id} style={styles.detailSection}><Text style={styles.rowTitle}>{accountStatus(a.status)}</Text>
      {!!a.at&&<Text style={styles.rowCaption}>连接于 {displayTime(a.at)}{a.blocked?' · 已限制部分操作':''}</Text>}
      {canConnect&&(removing?.base.id===a.id?<><Text style={styles.body}>断开后，{removing.review.agents.length} 个智能体将失去此账号。{removing.review.agents.map(x=>x.name).join('、')}</Text>
        {kind==='team'&&<Text style={styles.rowCaption}>活跃任务 {removing.review.tasks} · 自动化 {removing.review.autopilots} · 待处理申请 {removing.review.pending}</Text>}
        <Button danger title="确认断开账号" disabled={action.busy} onPress={()=>void action.run(async live=>{
          await disconnectAppAccount(scope,kind,a,removing.review,live);if(live())setRemoving(undefined);return '账号已断开。';
        },refresh)}/><Button secondary title="取消" onPress={()=>setRemoving(undefined)}/></>:
        <Button secondary danger title="断开账号" disabled={action.busy} onPress={()=>void action.run(async live=>{
          const review=await accountImpact(scope,kind,a);if(live())setRemoving({base:a,review});return '';
        })}/>)}
    </View>)}
    {canConnect?<Button title={list.length?'重新授权':'连接账号'} disabled={action.busy} onPress={connect}/>:
      !list.length&&!ask?.mine&&<Button title="申请连接团队账号" disabled={action.busy} onPress={()=>void action.run(async live=>{
        await requestTeamAccount(scope,slug,false,live);return '已向管理员提交申请。';
      },refresh)}/>}
    {kind==='team'&&ask&&(info.admin||ask.mine)&&<Button secondary title={info.admin?'清除团队账号申请':'撤回我的申请'} disabled={action.busy}
      onPress={()=>void action.run(async live=>{await requestTeamAccount(scope,slug,true,live);return '申请已更新。';},refresh)}/>}
    <WriteNotice text={action.notice}/></View>;
}
