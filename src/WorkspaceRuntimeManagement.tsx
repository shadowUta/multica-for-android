import {useCallback,useContext,useEffect,useImperativeHandle,useLayoutEffect,useMemo,useState,type Ref} from 'react';
import {AppState,ScrollView,View} from 'react-native';
import {isAdmin,type AdminScope} from './administrationApi';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {Choice,Field} from './DefinitionEditor';
import {useForegroundRead} from './useForegroundRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';
import {changeRuntimeAccess,deleteProfile,deleteRuntime,localMachines,mayManage,newerVersion,runtimeCatalog,runtimeDiagnostics,runtimeTypes,runtimeUpdate,
  saveProfile,saveRuntime,type Impact,type ManagedRuntime,type ProfileDraft,type RuntimeProfile,type Update} from './runtimeManagementApi';
type Props=AdminScope&{origin?:string;initialRuntimeId?:string;invalidation:number;onBack:()=>void;onBusy?:(v:boolean)=>void;ref?:Ref<{back:()=>boolean}>};
type Catalog=Awaited<ReturnType<typeof runtimeCatalog>>;
type Page={view:'list'}|{view:'runtime';id:string}|{view:'profile';id:string}|{view:'new'};
type Live=()=>boolean;
type Run=(f:(live:Live)=>Promise<string>)=>void;
const names:Record<string,string>={online:'在线',offline:'离线',local:'本地',cloud:'云端',public:'工作区可用',private:'仅指定成员可用',
  pending:'等待设备接收',scheduled:'等待任务完成',running:'更新中',completed:'更新完成',failed:'更新失败',cancelled:'已取消',
  session:'当前会话',weekly:'每周',weekly_opus:'每周 Opus',weekly_sonnet:'每周 Sonnet',allowed:'正常',warning:'接近上限',rejected:'已达上限'};
const name=(s:string)=>names[s] ?? s;
function ProfileForm({item,data,busy,save,cancel}:{item?:RuntimeProfile;data:Catalog;busy:boolean;save:(d:ProfileDraft)=>void;cancel:()=>void}) {
  const {styles}=useContext(ThemeContext);
  const machines=localMachines(data);
  const [d,set]=useState<ProfileDraft>(item ?? {daemon:machines[0]?.daemon ?? '',name:'',command:'',description:'',type:'codex',args:[],enabled:true});
  const patch=(v:Partial<ProfileDraft>)=>set({...d,...v});
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.name}>{item?'编辑执行配置':'新建执行配置'}</Text>
    <Field label="配置名称" value={d.name} onChange={name=>patch({name})} editable={!busy}/>
    <Choice label="运行机器" value={d.daemon} items={machines.map(r=>({id:r.daemon,name:r.device||r.name}))} onChange={daemon=>patch({daemon})} disabled={busy}/>
    {!item && <Choice label="兼容运行类型" value={d.type} items={runtimeTypes.map(id=>({id,name:id}))} onChange={type=>patch({type})} disabled={busy}/>}
    <Field label="可执行程序" value={d.command} onChange={command=>patch({command})} editable={!busy}/>
    <Field label="配置说明" value={d.description} onChange={description=>patch({description})} multiline editable={!busy}/>
    <Text style={styles.label}>固定启动参数</Text><Text style={styles.rowCaption}>每项作为一个参数交给运行设备。工作区成员可以查看这些参数。</Text>
    {d.args.map((a,i)=><View key={i} style={styles.field}>
      <Field label={'参数 '+(i+1)} value={a} onChange={v=>patch({args:d.args.map((p,index)=>i===index?v:p)})} editable={!busy}/>
      <Button title="移除参数" secondary accessibilityLabel={'移除参数 '+(i+1)} disabled={busy} onPress={()=>patch({args:d.args.filter((_,index)=>i!==index)})}/>
    </View>)}
    <Button title="添加固定参数" secondary disabled={busy} onPress={()=>patch({args:[...d.args,'']})}/>
    <Choice label="配置状态" value={d.enabled?'on':'off'} items={[{id:'on',name:'启用'},{id:'off',name:'停用'}]}
      onChange={v=>patch({enabled:v==='on'})} disabled={busy}/>
    <Button title="保存执行配置" disabled={busy || !d.daemon || !d.name.trim() || !d.command.trim() || d.args.some(v=>!v.trim())} onPress={()=>save(d)}/>
    <Button title="取消编辑" secondary disabled={busy} onPress={cancel}/>
  </View>;
}
function Diagnostic({scope,r,invalidation,requestId,busy,run,onUpdate,canEdit}:{scope:AdminScope;r:ManagedRuntime;invalidation:number;requestId?:string;
  busy:boolean;run:Run;onUpdate:(u:Update)=>void;canEdit:boolean}) {
  const {styles}=useContext(ThemeContext);
  const [target,setTarget]=useState(''),[confirmation,setConfirmation]=useState(false);
  const [release,setRelease]=useState<'idle'|'loading'|'failed'>('idle');
  const [lookup,setLookup]=useState(0);
  useEffect(()=>{
    if(!lookup)return;
    const controller=new AbortController();let current=true;
    const timeout=setTimeout(()=>controller.abort(),8000);
    void (async()=>{
      try {
        const resp=await fetch('https://api.github.com/repos/multica-ai/multica/releases/latest',{signal:controller.signal,credentials:'omit',redirect:'error',headers:{Accept:'application/vnd.github+json'}});
        const tag=(await resp.json()).tag_name;
        if(!resp.ok || typeof tag!=='string' || !/^v?\d+\.\d+\.\d+$/.test(tag))throw Error();
        if(current){setTarget(tag);setRelease('idle');}
      }catch{if(current)setRelease('failed');}
      finally{clearTimeout(timeout);}
    })();
    return ()=>{current=false;clearTimeout(timeout);controller.abort();};
  },[lookup]);
  const read=useForegroundRead(useCallback(()=>runtimeDiagnostics(scope,r,requestId),[scope,r.id,r.selectable,requestId]),15_000,invalidation);
  const d=read.data,u=d?.latest,active=!!u && ['pending','scheduled','running'].includes(u.status);
  return <View style={styles.detailSection}>
    <ReadStatus {...read} heading="设备诊断" label="设备诊断" onRefresh={()=>void read.refresh()}/>
    {d && <>
      <Text style={styles.label}>近 7 天用量　{d.tokens.toLocaleString()} Token · {d.unpriced?'≥ ':''}US${d.cost.toLocaleString('zh-CN',{maximumFractionDigits:6})}</Text>
      <Text style={styles.rowCaption}>按小时统计的任务总数　{d.eventCount}</Text>
      {d.windows.length?d.windows.map((w,i)=><Text key={i} style={styles.body}>{name(w.kind)}　{w.percent==null?'':w.percent+'% · '}{name(w.status)}{w.reset?' · '+new Date(w.reset).toLocaleString():''}</Text>):<Text style={styles.rowCaption}>设备尚未报告模型服务配额。</Text>}
      {!!u && <Text style={styles.label}>守护进程更新　{u.version} · {name(u.status)}</Text>}
      {u?.cancellable && canEdit && <Button title="取消待执行更新" secondary danger disabled={busy} onPress={()=>run(async live=>{
        const updated=await runtimeUpdate(scope,r,u,live);if(live()){onUpdate(updated);void read.refresh();}return '已取消更新。';
      })}/>}
      {!active && canEdit && r.mode==='local' && r.status==='online' && /^v?\d+\.\d+\.\d+$/.test(r.cli) && <>
        <Field label="目标 CLI 版本" value={target} editable={!busy && !confirmation} onChange={setTarget}/>
        <Button title={release==='loading'?'正在查询正式版本':'查询最新正式版本'} secondary disabled={busy || confirmation || release==='loading'}
          onPress={()=>{setRelease('loading');setLookup(lookup+1);}}/>
        {release==='failed' && <Text style={styles.body}>暂时无法读取发布版本，可输入目标正式版本。</Text>}
        {target && !newerVersion(target.trim(),r.cli) && <Text style={styles.rowCaption}>目标版本需高于设备当前版本 {r.cli}。</Text>}
        {confirmation?<><Text style={styles.body}>设备会在当前任务完成后更新至 {target.trim()}。</Text>
          <Button title="确认更新运行设备" disabled={busy} onPress={()=>run(async live=>{
            const updated=await runtimeUpdate(scope,r,target,live);if(live()){onUpdate(updated);setConfirmation(false);void read.refresh();}return '已收到服务端更新单。';
          })}/><Button title="暂不更新" secondary disabled={busy} onPress={()=>setConfirmation(false)}/></>:
          <Button title="安排设备更新" secondary disabled={busy || !newerVersion(target.trim(),r.cli)} onPress={()=>setConfirmation(true)}/>}
      </>}
    </>}
  </View>;
}
function Device({scope,r,data,invalidation,busy,run,leave,showProfile}:{scope:AdminScope;r:ManagedRuntime;data:Catalog;invalidation:number;
  busy:boolean;run:Run;leave:()=>void;showProfile:(id:string)=>void}) {
  const {styles}=useContext(ThemeContext);
  const [edit,setEdit]=useState<{kind:'settings'|'access'|'delete';base:ManagedRuntime}>();
  const [custom,setCustom]=useState(''),[limit,setLimit]=useState(''),[all,setAll]=useState(false);
  const [vis,setVis]=useState<'private'|'public'>('private'),[shared,setShared]=useState<string[]>([]),[plan,setPlan]=useState<Impact>();
  const [requestId,setRequestId]=useState<string>();
  const canEdit=mayManage(scope,data,r),owner=r.owner===scope.userId;
  function open(kind:'settings'|'access'|'delete') {
    setCustom(r.override);setLimit(r.concurrency==null?'':String(r.concurrency));setAll(false);setVis(r.visibility==='public'?'public':'private');setShared(r.shared);setPlan(undefined);setEdit({kind,base:r});
  }
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.name}>{r.name}</Text>
    <Text style={styles.body}>{[name(r.status),r.provider,name(r.mode)].filter(Boolean).join(' · ')}</Text>
    {!!r.device && <Text style={styles.body}>{r.device}</Text>}
    {!!r.cli && <Text style={styles.label}>CLI　{r.cli}</Text>}
    <Text style={styles.rowCaption}>{name(r.visibility)} · 并发上限 {r.concurrency ?? '跟随默认设置'}</Text>
    {!!r.lastSeen && <Text style={styles.rowCaption}>最近连接　{new Date(r.lastSeen).toLocaleString()}</Text>}
    {!!r.profile && data.profiles.some(p=>p.id===r.profile) && <Button title="查看绑定的执行配置" secondary onPress={()=>showProfile(r.profile)}/>}
    {!edit?<View style={styles.actions}>
      {canEdit && <Button title="名称与并发设置" secondary onPress={()=>open('settings')}/>}
      {owner && <Button title="设备共享权限" secondary onPress={()=>open('access')}/>}
      {canEdit && !r.profile && r.provider!=='qoder_cloud' && <Button title="移除运行设备" secondary danger onPress={()=>open('delete')}/>}
    </View>:<View style={styles.detailSection}>
      {edit.kind==='settings' && canEdit && <>
        <Field label="设备显示名称" value={custom} max={100} editable={!busy} onChange={setCustom}/>
        {!!r.daemon && <Choice label="名称适用范围" value={all?'all':'one'} disabled={busy} items={[{id:'one',name:'当前运行时'},{id:'all',name:'同一机器的全部运行时'}]} onChange={v=>setAll(v==='all')}/>}
        <Field label="最大并发任务（1–50，留空使用默认设置）" value={limit} editable={!busy} onChange={setLimit}/>
        <Button title="保存设备设置" disabled={busy || !!limit && (!/^\d+$/.test(limit)||+limit<1||+limit>50)} onPress={()=>run(async live=>{
          await saveRuntime(scope,edit.base,custom,limit?Number(limit):null,all,live);if(live())setEdit(undefined);return '已从服务核对设备设置。';
        })}/>
      </>}
      {edit.kind==='access' && owner && !plan && <>
        <Choice label="使用范围" value={vis} disabled={busy} items={[{id:'public',name:'工作区可用'},{id:'private',name:'仅指定成员可用'}]} onChange={v=>setVis(v==='public'?'public':'private')}/>
        {vis==='private' && <View style={styles.field}><Text style={styles.label}>另外允许使用的成员</Text>
          {data.people.filter(p=>p.user!==scope.userId && p.role!=='guest').map(p=><Button key={p.user} title={p.name+(shared.includes(p.user)?' · 已允许':' · 未允许')}
            secondary disabled={busy} onPress={()=>setShared(shared.includes(p.user)?shared.filter(id=>id!==p.user):[...shared,p.user])}/>)}</View>}
      </>}
      {((edit.kind==='access' && owner)||(edit.kind==='delete' && canEdit)) && <>
        {plan?<><Text style={styles.rowTitle}>请核对受影响的工作</Text>{plan.agents.map(a=><Text key={a.id} style={styles.body}>{a.name}</Text>)}
          <Text style={styles.body}>将解除 {plan.agents.length} 个智能体的设备绑定。{plan.kind==='visibility'?'涉及 '+plan.tasks.length+' 个运行任务。':'相关运行任务将取消。'}相关自动化可能暂停。</Text></>:
          edit.kind==='delete' && <Text style={styles.body}>移除「{r.name}」的服务端登记。它将从工作区运行设备列表中消失。</Text>}
        <Button title={plan?'确认解除绑定并继续':edit.kind==='delete'?'确认移除设备':'确认保存共享权限'} danger={!!plan||edit.kind==='delete'} disabled={busy} onPress={()=>run(async live=>{
          const result=edit.kind==='delete'?await deleteRuntime(scope,edit.base,live,plan):await changeRuntimeAccess(scope,edit.base,vis,shared,live,plan);
          if(live()){setPlan(result);if(!result){setEdit(undefined);if(edit.kind==='delete')leave();}}
          return result?'请核对服务返回的影响范围。':'已核对变更结果。';
        })}/>
      </>}
      <Button title="取消操作" secondary disabled={busy} onPress={()=>{setEdit(undefined);setPlan(undefined);}}/>
    </View>}
    {r.selectable?<Diagnostic scope={scope} r={r} canEdit={canEdit} invalidation={invalidation} requestId={requestId} onUpdate={u=>setRequestId(u.id)} busy={busy} run={run}/>:
      <EmptyState>设备所有者尚未向当前账号开放诊断数据。</EmptyState>}
  </View>;
}
export function WorkspaceRuntimeManagement(props:Props) {
  return <PageView key={JSON.stringify([props.origin,props.workspace.id,props.userId,props.initialRuntimeId])} {...props}/>;
}
function PageView({workspace,userId,connection,invalidation,initialRuntimeId,onBack,onBusy,ref}:Props) {
  const {styles}=useContext(ThemeContext),scope=useMemo(()=>({workspace,userId,connection}),[workspace,userId,connection]);
  const read=useForegroundRead(useCallback(()=>runtimeCatalog(scope),[scope]),40_000,invalidation);
  const data=read.data,action=useWorkspaceWrite(workspace.id);
  const [page,setPage]=useState<Page>(initialRuntimeId?{view:'runtime',id:initialRuntimeId}:{view:'list'});
  const [edit,setEdit]=useState(false),[remove,setRemove]=useState(false),[origin,setOrigin]=useState('');
  const [editBase,setEditBase]=useState<RuntimeProfile>();
  const go=(to:Page)=>{action.clearNotice();setPage(to);setEdit(false);setRemove(false);setEditBase(undefined);};
  function back() {
    if(action.busy)return true;
    if(edit||remove){setEdit(false);setRemove(false);return true;}
    if(page.view==='profile' && origin){go({view:'runtime',id:origin});setOrigin('');return true;}
    if(page.view==='list' || (page.view==='runtime' && initialRuntimeId===page.id))return false;
    go({view:'list'});return true;
  }
  useImperativeHandle(ref,()=>({back}));
  useLayoutEffect(()=>{onBusy?.(action.busy);return ()=>onBusy?.(false);},[action.busy,onBusy]);
  const run:Run=job=>void action.run(live=>job(()=>live() && AppState.currentState==='active'),read.refresh);
  const r=page.view==='runtime'?data?.items.find(x=>x.id===page.id):undefined;
  const p=page.view==='profile'?data?.profiles.find(x=>x.id===page.id):undefined;
  const admin=data && isAdmin(data.role);
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent,styles.widePane]} keyboardShouldPersistTaps="handled">
    <Button title={page.view==='list'||initialRuntimeId && page.view==='runtime'?'返回':'返回上一级'} secondary disabled={action.busy} onPress={()=>{if(!back())onBack();}}/>
    <ReadStatus {...read} heading="运行设备管理" label="设备目录" onRefresh={()=>void read.refresh()}/>
    {data && (page.view==='list'?<>
      <Text accessibilityRole="header" style={styles.name}>已登记的运行设备</Text>
      {!data.items.length && <EmptyState>工作区尚无已登记的运行设备。</EmptyState>}
      {data.items.map(i=><Button key={i.id} title={i.name+' · '+name(i.status)} secondary onPress={()=>go({view:'runtime',id:i.id})}/>)}
      <Text accessibilityRole="header" style={styles.name}>自定义执行配置</Text>
      {admin && !!localMachines(data).length && <Button title="新建执行配置" onPress={()=>go({view:'new'})}/>}
      {!data.profiles.length && <EmptyState>暂无执行配置。{admin && !localMachines(data).length?'配置需绑定已登记的本地 daemon。':''}</EmptyState>}
      {data.profiles.map(v=><Button key={v.id} title={v.name+' · '+(v.enabled?'已启用':'已停用')} secondary onPress={()=>go({view:'profile',id:v.id})}/>)}
    </>:page.view==='runtime' && r?<Device key={r.id} scope={scope} r={r} data={data} invalidation={invalidation} busy={action.busy} run={run}
      leave={()=>{if(initialRuntimeId)onBack();else go({view:'list'});}} showProfile={id=>{setOrigin(r.id);go({view:'profile',id});}}/>:
      (page.view==='new'||p && edit) && admin && (page.view==='new'||editBase)?<ProfileForm key={page.view==='new'?'new':p!.id} item={editBase} data={data} busy={action.busy}
        cancel={()=>{if(page.view==='new')go({view:'list'});else setEdit(false);}} save={draft=>run(async live=>{
          const saved=await saveProfile(scope,editBase,draft,live);if(live()){if(saved)go({view:'profile',id:saved.id});else setEdit(false);}return '已从服务核对执行配置。';
        })}/>:p?<View style={styles.form}>
        <Text style={styles.name}>{p.name}</Text><Text style={styles.body}>{p.description}</Text>
        <Text style={styles.label}>{p.type} · {p.enabled?'已启用':'已停用'}</Text><Text style={styles.body}>可执行程序　{p.command}</Text>
        {!!p.args.length && <Text style={styles.body}>固定参数　{p.args.join('　')}</Text>}
        {admin && (remove?<><Text style={styles.body}>删除「{p.name}」及相应运行实例。服务会检查仍在使用这些实例的智能体。</Text>
          <Button title="确认删除执行配置" disabled={action.busy} danger onPress={()=>run(async live=>{
            await deleteProfile(scope,editBase!,live);if(live())go({view:'list'});return '服务已确认删除执行配置。';
          })}/><Button title="取消" secondary disabled={action.busy} onPress={()=>setRemove(false)}/></>:
          <><Button title="编辑执行配置" secondary onPress={()=>{setEditBase(p);setEdit(true);}}/><Button title="删除执行配置" secondary danger onPress={()=>{setEditBase(p);setRemove(true);}}/></>)}
      </View>:<EmptyState>当前账号无法访问此设备或配置。</EmptyState>)}
    <WriteNotice text={action.notice}/>
  </ScrollView>;
}
