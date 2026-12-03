import {useCallback,useContext,useImperativeHandle,useLayoutEffect,useMemo,useState,type Ref} from 'react';
import {AppState,ScrollView,View} from 'react-native';
import {isAdmin,type AdminScope} from './administrationApi';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {Choice,DefinitionEditor} from './DefinitionEditor';
import {useForegroundRead} from './useForegroundRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';
import {areas,blankDefinition,canWrite,categories,definitions,moveStatus,persistDefinition,previewWorkflow,propertyTypes,removeDefinition,
  type Area,type Directory,type Draft,type Entry,type Plan} from './workflowSettingsApi';

type Props=AdminScope&{origin?:string;invalidation:number;onBack:()=>void;onBusy?:(busy:boolean)=>void;ref?:Ref<{back:()=>boolean}>};
type Edit={entry?:Entry;draft:Draft;approval?:{plan:Plan;mapping:Record<string,string>}};
const stateName=(entry:Entry,area:Area)=>entry.archived?'已归档':entry.system?(area==='statuses'?'内置状态':'默认工作流'):'';
const destructive=(entry:Entry,area:Area)=>area==='properties'?(entry.archived?'恢复':'归档'):area==='statuses'?'归档':'删除';
function details(entry:Entry,area:Area,data:Directory) {
  if(area==='workflows')return entry.steps.map(s=>data.statuses.find(row=>row.key===s.status_key)?.name ?? s.status_key).join(' → ');
  if(area==='properties')return (propertyTypes[entry.type as keyof typeof propertyTypes] ?? entry.type)+' · '+entry.used+' 个议题使用';
  if(area==='statuses')return (categories[entry.category as keyof typeof categories] ?? entry.category)+' · '+entry.key;
  return entry.used+' 处使用';
}
export function WorkspaceWorkflowSettings(props:Props) {
  return <Settings key={JSON.stringify([props.origin,props.userId,props.workspace.id,props.workspace.slug])} {...props}/>;
}
function Settings({workspace,connection,userId,invalidation,onBack,onBusy,ref}:Props) {
  const {styles}=useContext(ThemeContext);
  const scope=useMemo(()=>({workspace,connection,userId}),[workspace,connection,userId]);
  const [area,setArea]=useState<Area>('issueLabels');
  const [edit,setEdit]=useState<Edit>(), [removing,setRemoving]=useState<Entry>();
  const [confirmOptions,setConfirmOptions]=useState(false),[archived,setArchived]=useState(false);
  const action=useWorkspaceWrite(workspace.id);
  const read=useForegroundRead(useCallback(()=>definitions(scope,area),[scope,area]),40_000,invalidation);
  const data=read.data;
  useLayoutEffect(()=>{onBusy?.(action.busy);return ()=>onBusy?.(false);},[onBusy,action.busy]);
  function cancel(){setEdit(undefined);setRemoving(undefined);setConfirmOptions(false);}
  function back(){
    if(action.busy)return true;
    if(edit?.approval) {setEdit({...edit,approval:undefined});return true;}
    if(confirmOptions){setConfirmOptions(false);return true;}
    if(edit||removing){cancel();return true;}
    return false;
  }
  useImperativeHandle(ref,()=>({back}));
  const begin=(entry?:Entry)=>{action.clearNotice();setEdit({entry,draft:entry?{...entry}:{...blankDefinition(),
    category:data?.statuses.some(e=>e.category==='started')?'started':'in_progress'}});};
  const run=(job:(live:()=>boolean)=>Promise<string>)=>void action.run(live=>job(()=>live() && AppState.currentState==='active'),read.refresh);
  function save() {
    if(!edit)return;
    const {entry,draft,approval}=edit;
    if(area==='workflows' && entry && !approval && JSON.stringify(draft.steps)!==JSON.stringify(entry.steps)) {
      run(async live=>{
        const plan=await previewWorkflow(scope,entry,draft,live);
        if(live())setEdit({...edit,approval:{plan,mapping:Object.fromEntries(plan.required.map(r=>[r.key,r.suggested]))}});
        return '';
      });
      return;
    }
    if(area==='properties' && entry && !confirmOptions && entry.options.some(o=>!draft.options.some(n=>o.id===n.id))) {
      setConfirmOptions(true);return;
    }
    run(async live=>{
      await persistDefinition(scope,area,entry,draft,live,approval);
      if(live())cancel();
      return '已从服务读取保存结果。';
    });
  }
  const currentEdit=edit?.entry && data?.list.find(i=>i.id===edit.entry?.id);
  const editing=edit && data && (!edit.entry || currentEdit) && canWrite(area,data.role,userId,currentEdit);
  const currentRemove=removing && data?.list.find(i=>i.id===removing.id);
  const editingChanged=!!(currentEdit && currentEdit.updated!==edit?.entry?.updated);
  const shown=data?.list.filter(i=>i.archived===archived) ?? [];
  const inPanel=!!(edit||removing);
  return <ScrollView contentContainerStyle={[styles.paneContent,styles.widePane]} style={styles.workspaceFrame} keyboardShouldPersistTaps="handled">
    <Button title={inPanel?'返回列表':'返回管理'} secondary disabled={action.busy} onPress={()=>{if(!back())onBack();}}/>
    <ReadStatus {...read} heading={inPanel?areas[area]:'标签、状态与工作流'} label={areas[area]} onRefresh={()=>void read.refresh()}/>
    {!inPanel && <Choice label="设置项目" value={area} items={Object.entries(areas).map(([id,name])=>({id,name}))} disabled={action.busy}
      onChange={v=>{setArea(v as Area);setArchived(false);action.clearNotice();}}/>}
    {data && (inPanel ? editing && edit ? <View style={styles.form}>
      {editingChanged?<><EmptyState>配置已被其他人修改。重新载入后可继续编辑。</EmptyState>
        <Button title="放弃草稿并载入最新配置" danger disabled={action.busy} onPress={()=>begin(currentEdit)}/></> :
        edit.approval?<View style={styles.form}>
          <Text accessibilityRole="header" style={styles.name}>确认工作流变更</Text>
          <Text style={styles.body}>共 {edit.approval.plan.total} 个议题，其中 {edit.approval.plan.affected} 个需要迁移状态。</Text>
          {edit.approval.plan.required.map(r=><Choice key={r.key} label={(data.statuses.find(s=>s.key===r.key)?.name ?? r.key)+' · '+r.count+' 个议题迁移到'}
            value={edit.approval!.mapping[r.key]} items={edit.draft.steps.map(s=>({id:s.status_key,name:data.statuses.find(x=>x.key===s.status_key)?.name ?? s.status_key}))}
            disabled={action.busy} onChange={v=>setEdit({...edit,approval:{plan:edit.approval!.plan,mapping:{...edit.approval!.mapping,[r.key]:v}}})}/>)}
          <Button title="确认保存工作流" disabled={action.busy} onPress={save}/>
          <Button title="继续编辑" secondary disabled={action.busy} onPress={()=>setEdit({...edit,approval:undefined})}/>
        </View>:confirmOptions?<View style={styles.field}><Text style={styles.body}>已移除的选项将从属性定义中删除。请核对已有议题对这些选项的使用情况。</Text>
          <Button title="确认移除选项并保存" danger disabled={action.busy} onPress={save}/>
          <Button title="继续编辑" secondary disabled={action.busy} onPress={()=>setConfirmOptions(false)}/></View>:
        <DefinitionEditor area={area} entry={edit.entry} data={data} draft={edit.draft} setDraft={draft=>setEdit({...edit,draft})}
          busy={action.busy} onSave={save} onCancel={cancel}/>}
    </View>:currentRemove && removing && canWrite(area,data.role,userId,currentRemove)?<View style={styles.field}>
      <Text style={styles.name}>{destructive(removing,area)}「{currentRemove.name}」？</Text>
      <Text style={styles.body}>{area==='statuses'?'仍有议题或工作流使用的状态需先迁移。':area==='workflows'?'仍有项目使用的工作流需先切换。':
        area==='properties'?'归档会保留已有议题的值，恢复后可以再次填写。':'删除标签后，该标签也会从已关联的内容中移除。'}</Text>
      <Button title={'确认'+destructive(removing,area)} danger={!(area==='properties' && removing.archived)} disabled={action.busy} onPress={()=>run(async live=>{
        await removeDefinition(scope,area,removing,live); if(live())cancel();return '已从服务核对变更。';
      })}/><Button title="取消" secondary disabled={action.busy} onPress={cancel}/>
    </View>:<EmptyState>当前账号无法管理此项，或内容已移除。</EmptyState>:<>
      {canWrite(area,data.role,userId) && !archived && <Button title={'新建'+areas[area]} onPress={()=>begin()}/>}
      {(area==='properties'||area==='statuses') && <Button title={archived?'查看使用中':'查看已归档'} secondary onPress={()=>setArchived(!archived)}/>}
      {!shown.length && <EmptyState>此列表暂无项目。</EmptyState>}
      {shown.map(e=>{
        const group=data.list.filter(s=>s.category===e.category && !s.archived);
        return <View key={e.id} style={styles.detailSection}>
          <Text accessibilityRole="header" style={styles.rowTitle}>{e.name}</Text>
          <Text style={styles.rowCaption}>{[stateName(e,area),details(e,area,data)].filter(Boolean).join(' · ')}</Text>
          {!!e.description && <Text style={styles.body}>{e.description}</Text>}
          {area==='properties' && !!e.options.length && <Text style={styles.rowCaption}>{e.options.map(o=>o.name).join(' · ')}</Text>}
          <View style={styles.actions}>
            {canWrite(area,data.role,userId,e) && <>
              {!e.archived && <Button title="编辑" accessibilityLabel={'编辑'+e.name} secondary onPress={()=>begin(e)}/>}
              {!e.system && <Button title={destructive(e,area)} accessibilityLabel={destructive(e,area)+e.name} secondary danger={!e.archived}
                disabled={area==='workflows' && !!e.projects.length} onPress={()=>{action.clearNotice();setRemoving(e);}}/>}
            </>}
            {area==='statuses' && !e.archived && isAdmin(data.role) && group.length>1 && ([-1,1] as const).map(d=>
              <Button key={d} title={d<0?'上移':'下移'} accessibilityLabel={(d<0?'上移':'下移')+e.name} secondary
                disabled={action.busy || (d<0?group[0]:group.at(-1))?.id===e.id} onPress={()=>run(async live=>{
                  await moveStatus(scope,e,group,d,live);return '已保存状态顺序。';
                })}/>)}
          </View>
        </View>;
      })}
    </>)}
    <WriteNotice text={action.notice}/>
  </ScrollView>;
}
