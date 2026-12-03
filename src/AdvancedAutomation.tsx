import {useCallback,useContext,useEffect,useState} from 'react';
import {AppState,TextInput,View} from 'react-native';
import {Button,EmptyState,ReadStatus,Text,ThemeContext,useWorkspaceTextStyle} from './controls';
import {Choice,Field} from './DefinitionEditor';
import {useForegroundRead} from './useForegroundRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';
import {TriggerEditor} from './AutomationTriggerEditor';
import {automationChoices,automationSettings,changeCollaborator,cronPreview,deleteRule,editTrigger,historyDetail,saveTarget,saveTrigger,saveWakeupDefault,wakeupDefaults,
  webhookAddress,type AutomationSettings,type TargetDraft,type Trigger,type TriggerAction,type WakeRule} from './automationSettingsApi';
import {stateLabel} from './workflowDisplay';
import type {AdminScope} from './administrationApi';
import type {HistoryKind} from './autopilots';
type Props={scope:AdminScope;invalidation:number};
type Panel={name:'target'|'access'|'new'|'delete';base:AutomationSettings}|{name:'edit'|TriggerAction;base:AutomationSettings;trigger:Trigger};
export function SystemWakeupSettings({scope,invalidation}:Props) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>wakeupDefaults(scope),[scope]),45_000,invalidation),action=useWorkspaceWrite(scope.workspace.id);
  const [base,setBase]=useState<WakeRule>(),[text,setText]=useState(''),[enabled,setEnabled]=useState(false);
  const current=base && read.data?.rules.find(r=>r.key===base.key);
  const matching=current && current.text===base?.text && current.enabled===base?.enabled;
  return <View style={styles.form}>
    <ReadStatus {...read} heading="系统唤醒" label="系统唤醒" onRefresh={()=>void read.refresh()}/>
    {read.data?.rules.map(r=><View key={r.key} style={styles.detailSection}>
      <Text style={styles.name}>{r.key==='child_done'?'子议题完成时唤醒':r.key}</Text>
      <Text style={styles.label}>{r.enabled?'已启用':'已停用'} · {r.customized} 个议题已单独配置</Text>
      <Text style={styles.body}>{r.text||r.builtin}</Text>
      {read.data!.admin && r.key==='child_done' && (!base?<Button title="编辑默认唤醒" secondary onPress={()=>{setBase(r);setText(r.text);setEnabled(r.enabled);}}/>:
        <View style={styles.field}>
          <Choice label="默认唤醒" value={enabled?'on':'off'} items={[{id:'on',name:'启用'},{id:'off',name:'停用'}]} disabled={action.busy} onChange={v=>setEnabled(v==='on')}/>
          <Field label="唤醒指令（留空使用内置指令）" value={text} multiline editable={!action.busy} onChange={setText}/>
          {!matching && <Text style={styles.notice}>默认设置已变更，请重新打开编辑器核对。</Text>}
          <Button title="保存默认唤醒" disabled={!matching || action.busy} onPress={()=>void action.run(async live=>{
            await saveWakeupDefault(scope,base,enabled,text,()=>live() && AppState.currentState==='active');if(live())setBase(undefined);return '已从服务核对默认唤醒。';
          },read.refresh)}/><Button title="取消编辑" secondary disabled={action.busy} onPress={()=>setBase(undefined)}/>
        </View>)}
    </View>)}
    <WriteNotice text={action.notice}/>
  </View>;
}
function TargetForm({s,scope,busy,save,cancel}:{s:AutomationSettings;scope:AdminScope;busy:boolean;save:(d:TargetDraft)=>void;cancel:()=>void}) {
  const {styles}=useContext(ThemeContext), [draft,setDraft]=useState<TargetDraft>(s);
  const read=useForegroundRead(useCallback(()=>automationChoices(scope),[scope]),60_000,0);
  const data=read.data;
  const patch=(p:Partial<TargetDraft>)=>setDraft({...draft,...p});
  const target=draft.targetType+'/'+draft.target;
  return <View style={styles.form}><ReadStatus {...read} label="执行目标" onRefresh={()=>void read.refresh()}/>
    {data && <>
      <Choice label="执行目标" value={target} disabled={busy} items={data.targets.map(t=>({id:t.type+'/'+t.id,name:(t.type==='agent'?'智能体 · ':'小队 · ')+t.name}))}
        onChange={v=>{const [targetType,target]=v.split('/');patch({targetType,target});}}/>
      <Choice label="执行模式" value={draft.mode} disabled={busy} items={[{id:'create_issue',name:'创建议题'},{id:'run_only',name:'仅运行'}]} onChange={mode=>patch({mode})}/>
      <Choice label="目标项目" value={draft.project} disabled={busy} items={[{id:'',name:'无项目'},...data.projects]} onChange={project=>patch({project})}/>
      {draft.mode==='create_issue' && <Field label="议题标题模板" value={draft.template} editable={!busy} onChange={template=>patch({template})}/>}
      <Text style={styles.label}>新建议题的订阅成员</Text>
      {data.people.filter(m=>m.role!=='guest').map(p=><Button key={p.user} title={p.name+(draft.subscribers.includes(p.user)?' · 已订阅':' · 未订阅')}
        secondary disabled={busy} onPress={()=>patch({subscribers:draft.subscribers.includes(p.user)?draft.subscribers.filter(id=>id!==p.user):[...draft.subscribers,p.user]})}/>)}
      <Button title="保存执行目标" disabled={busy||!draft.target} onPress={()=>save(draft)}/>
    </>}
    <Button title="取消编辑" secondary disabled={busy} onPress={cancel}/>
  </View>;
}
function Collaborators({scope,s,busy,change}:{scope:AdminScope;s:AutomationSettings;busy:boolean;change:(user:string,add:boolean)=>void}) {
  const {styles}=useContext(ThemeContext), [selected,setSelected]=useState('');
  const read=useForegroundRead(useCallback(()=>automationChoices(scope),[scope]),60_000,0);
  return <View style={styles.field}><ReadStatus {...read} heading="协作者" label="工作区成员" onRefresh={()=>void read.refresh()}/>
    {read.data?.people.filter(p=>p.user!==s.owner && p.role==='member').map(p=><Button key={p.user} secondary disabled={busy}
      title={p.name+(s.collaborators.includes(p.user)?' · 可编辑':' · 未授权')} onPress={()=>setSelected(p.user)}/>)}
    {selected && <><Button title={s.collaborators.includes(selected)?'确认撤销协作权限':'确认授予协作权限'} danger={s.collaborators.includes(selected)}
      disabled={busy} onPress={()=>{change(selected,!s.collaborators.includes(selected));setSelected('');}}/>
      <Button title="取消" secondary disabled={busy} onPress={()=>setSelected('')}/></>}
  </View>;
}
export function AutomationRecordDetail({scope,id,kind,item}:{scope:AdminScope;id:string;kind:HistoryKind;item:string}) {
  const {styles}=useContext(ThemeContext);
  const read=useForegroundRead(useCallback(()=>historyDetail(scope,id,kind,item),[scope,id,kind,item]),45_000,0),d=read.data;
  return <View style={styles.field}><ReadStatus {...read} heading={kind==='runs'?'运行详情':'投递详情'} label="历史详情" onRefresh={()=>void read.refresh()}/>
    {d && <><Text style={styles.label}>{stateLabel(d.status)} · {stateLabel(d.source)}{d.action?' · '+d.action:''}</Text>
      {!!d.reason && <Text style={styles.body}>原因　{d.reason}</Text>}
      {!!d.signature && <Text style={styles.body}>签名校验　{d.signature}</Text>}
      {d.attempts!==undefined && <Text style={styles.body}>投递次数　{d.attempts}</Text>}
      {d.response!==undefined && <Text style={styles.body}>响应状态　{d.response}</Text>}
      {!!d.time && <Text style={styles.rowCaption}>开始　{new Date(d.time).toLocaleString()}</Text>}
      {!!d.completed && <Text style={styles.rowCaption}>最近结果　{new Date(d.completed).toLocaleString()}</Text>}
      {(['issue','task','run'] as const).map((k,i)=>d[k]?<Text key={k} selectable style={styles.body}>{['关联议题','关联任务','关联运行'][i]}　{d[k]}</Text>:null)}
    </>}</View>;
}
export function AdvancedAutomation({scope,id,origin,invalidation,onDelete}:{id:string;origin:string;onDelete:()=>void}&Props) {
  const {styles}=useContext(ThemeContext),input=useWorkspaceTextStyle(styles.input);
  const read=useForegroundRead(useCallback(()=>automationSettings(scope,id),[scope,id]),35_000,invalidation),s=read.data;
  const act=useWorkspaceWrite(id),[panel,setPanel]=useState<Panel>(),[secret,setSecret]=useState('');
  const [address,setAddress]=useState<{id:string;url:string;stamp:string}>();
  const close=()=>{setSecret('');setPanel(undefined);setAddress(undefined);};
  useEffect(()=>{if(!s?.writable){setSecret('');setAddress(undefined);setPanel(undefined);}},[s?.writable]);
  useEffect(()=>{const sub=AppState.addEventListener('change',state=>{if(state!=='active'){setAddress(undefined);setSecret('');}});return ()=>sub.remove();},[]);
  const run=(job:(live:()=>boolean)=>Promise<string>)=>void act.run(live=>job(()=>live() && AppState.currentState==='active'),read.refresh);
  const targetTrigger=panel && 'trigger' in panel && s?.triggers.find(t=>t.id===panel.trigger.id);
  const menu=(v:Panel)=>{act.clearNotice();setAddress(undefined);setSecret('');setPanel(v);};
  const update=(p:Panel)=>run(async live=>{
    if(!('trigger' in p)||p.name==='edit')return '';
    try {await editTrigger(scope,id,p.trigger,p.name,live,secret);}
    finally{if(live())setSecret('');}
    if(live())close();return '已从服务核对触发器变更。';
  });
  return <View style={styles.form}>
    <ReadStatus {...read} heading="自动化高级设置" label="自动化配置" onRefresh={()=>void read.refresh()}/>
    {s && (panel && s.writable ? <View style={styles.form}>
      {panel.name==='target'?<TargetForm s={panel.base} scope={scope} busy={act.busy} cancel={close} save={d=>run(async live=>{
        await saveTarget(scope,panel.base,d,live);if(live())close();return '已保存执行目标。';
      })}/>:panel.name==='access' && s.manage?<Collaborators scope={scope} s={s} busy={act.busy} change={(user,add)=>run(async live=>{
        await changeCollaborator(scope,s,user,add,live);return '已核对协作权限。';
      })}/>:panel.name==='new'||panel.name==='edit'&&targetTrigger?<TriggerEditor key={panel.name} editing={panel.name==='edit'} busy={act.busy}
        base={'trigger' in panel?panel.trigger:{kind:'webhook',cron:'0 9 * * *',zone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC',provider:'generic',label:'',filters:[]}}
        preview={(c,z)=>cronPreview(scope,c,z)} cancel={close} submit={d=>run(async live=>{
          await saveTrigger(scope,id,d,'trigger' in panel?panel.trigger:undefined,live);if(live())close();return '已保存触发器。';
        })}/>:panel.name==='delete' && !('trigger' in panel)?<>
        <Text style={styles.body}>删除整个自动化规则「{s.title}」及其触发器？</Text>
        <Button title="确认删除自动化规则" danger disabled={act.busy} onPress={()=>run(async live=>{
          await deleteRule(scope,panel.base,live);if(live())onDelete();return '已删除自动化。';
        })}/>
      </>:targetTrigger && 'trigger' in panel?<>
        <Text style={styles.rowTitle}>{targetTrigger.label||targetTrigger.kind}</Text>
        {panel.name==='secret'?<><Text style={styles.body}>签名密钥只写入服务。留空并确认会关闭签名验证。</Text>
          <TextInput accessibilityLabel="新的签名密钥" secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!act.busy}
            value={secret} {...input} onChangeText={setSecret}/></>:
          <Text style={styles.body}>{panel.name==='rotate'?'轮换后旧 Webhook 地址会立即失效。请在事件来源更新地址。':
            panel.name==='toggle'?(targetTrigger.enabled?'停用这个触发器？':'启用这个触发器？'):'删除此触发器？'}</Text>}
        <Button title={panel.name==='rotate'?'确认轮换地址':panel.name==='secret'?(secret?'保存新签名密钥':'确认清除签名密钥'):panel.name==='delete'?'确认删除触发器':'确认更改启用状态'}
          danger={panel.name==='rotate'||panel.name==='delete'||panel.name==='secret'&&!secret} disabled={act.busy} onPress={()=>update(panel)}/>
      </>:<EmptyState>此配置已不可用。</EmptyState>}
      {!['target','new','edit'].includes(panel.name) && <Button title="返回高级设置" secondary disabled={act.busy} onPress={close}/>}
    </View>:<>
      <Text style={styles.body}>{s.mode==='run_only'?'仅运行':'创建议题'} · {s.targetType==='squad'?'执行小队':'执行智能体'}</Text>
      {s.writable && <View style={styles.actions}><Button title="编辑执行目标" secondary onPress={()=>menu({name:'target',base:s})}/>
        <Button title="新建触发器" secondary onPress={()=>menu({name:'new',base:s})}/>
        {s.manage && <Button title="管理协作者" secondary onPress={()=>menu({name:'access',base:s})}/>}
      </View>}
      {!s.triggers.length && <EmptyState>尚无触发器。</EmptyState>}
      {s.triggers.map(t=><View style={styles.detailSection} key={t.id}>
        <Text style={styles.rowTitle}>{t.label||t.kind} · {t.enabled?'已启用':'已停用'}</Text>
        {t.kind==='schedule' && <Text style={styles.body}>{t.cron} · {t.zone}</Text>}
        {t.kind==='webhook' && <Text style={styles.body}>{t.provider||'通用'} · {t.signed?'已设置签名密钥':'未设置签名密钥'} · {t.filters.length?t.filters.map(f=>f.event).join('、'):'全部事件'}</Text>}
        {s.writable && <View style={styles.actions}>
          {(['edit','toggle',...(t.kind==='webhook'?['rotate','secret'] as const:[]),'delete'] as const).map(cmd=>
            <Button key={cmd} secondary danger={cmd==='delete'} title={{edit:'编辑触发器',toggle:t.enabled?'停用触发器':'启用触发器',rotate:'轮换地址',secret:'设置签名密钥',delete:'删除触发器'}[cmd]}
              disabled={act.busy} onPress={()=>menu({name:cmd,base:s,trigger:t})}/>)}
          {t.kind==='webhook' && <Button title={address?.id===t.id?'隐藏 Webhook 地址':'查看 Webhook 地址'} secondary disabled={act.busy} onPress={()=>{
            if(address?.id===t.id){setAddress(undefined);return;}
            run(async live=>{const url=await webhookAddress(scope,id,t.id,origin);if(live())setAddress({id:t.id,url,stamp:t.updated});return '';});
          }}/>}
        </View>}
        {s.writable && address?.id===t.id && address.stamp===t.updated && <Text style={styles.body} selectable>{address.url}</Text>}
      </View>)}
      {s.writable && <Button title="删除自动化规则" secondary danger onPress={()=>menu({name:'delete',base:s})}/>}
    </>)}
    <WriteNotice text={act.notice}/>
  </View>;
}
