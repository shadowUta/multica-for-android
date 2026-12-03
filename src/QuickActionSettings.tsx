import {useCallback,useContext,useImperativeHandle,useState} from 'react';
import {View} from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import ArchiveRestore from 'lucide-react-native/icons/archive-restore';
import Pencil from 'lucide-react-native/icons/pencil';
import Plus from 'lucide-react-native/icons/plus';
import {ConfirmAction,Field,useAdminAction,type PanelProps} from './AdminForm';
import {agentChoices,catalog,isAdmin} from './administrationApi';
import {SettingsChoice} from './AccountProfileSettings';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {actionCatalog,actionProblem,canEditAction,saveAction,setActionStatus,type ActionDraft,type CatalogAction} from './quickActionCatalog';
import {useRead} from './useRead';
import {WriteNotice} from './WorkspaceWrite';

const blank:ActionDraft={name:'',description:'',prompt:'',visibility:'private',assignee_type:'',assignee_id:''};
export function QuickActionSettings(props:PanelProps){
  const {workspace,connection,userId,role,invalidation}=props,{styles}=useContext(ThemeContext);
  const [selected,select]=useState(''),[search,setSearch]=useState(''),[archived,showArchived]=useState(false);
  const [draft,edit]=useState<ActionDraft>(),[base,setBase]=useState<CatalogAction>();
  const rows=useRead(useCallback(()=>actionCatalog({workspace,connection,userId}),[workspace,connection,userId]),30000,invalidation);
  const options=useRead(useCallback(async()=>{
    const scope={workspace,connection,userId};
    if(draft?.assignee_type==='agent')return (await agentChoices(scope)).filter(x=>x.callable).map(x=>({id:x.id,name:x.name}));
    if(draft?.assignee_type==='squad')return (await catalog(scope,'squads')).filter(x=>!x.archived).map(x=>({id:x.id,name:x.name}));
    return [];
  },[workspace,connection,userId,draft?.assignee_type]),30000,invalidation,undefined,!!draft?.assignee_type);
  const write=useAdminAction(props,'quick-actions');
  function close(){edit(undefined);setBase(undefined);}
  useImperativeHandle(props.panelRef,()=>({back(){
    if(write.busy)return true;
    if(draft){close();return true;}
    if(selected){select('');return true;}
    return false;
  }}),[draft,selected,write.busy]);
  const list=rows.error?[]:(rows.data??[]).filter(row=>(row.status==='archived')===archived&&
    (row.name+' '+row.description+' '+row.target).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b)=>b.uses-a.uses||a.name.localeCompare(b.name));
  const change=(v:Partial<ActionDraft>)=>draft&&edit({...draft,...v});
  const item=rows.data?.find(x=>x.id===selected);
  const problem=draft&&actionProblem(draft);
  const working=write.busy;
  function transition(item:CatalogAction,status:'active'|'archived'|'delete'){
    void write.run(async(live,roleNow)=>{
      await setActionStatus(props,roleNow,item,status);
      if(live())select('');
      return status==='delete'?'动作已删除。':status==='active'?'动作已恢复。':'动作已归档。';
    },rows.refresh);
  }
  return <View style={styles.form}>
    <Text style={styles.body}>将常用指令存为快捷动作，在议题详情里即可调用。</Text>
    <ReadStatus {...rows} label="议题快捷动作" onRefresh={()=>void rows.refresh()}/>
    {!rows.error&&rows.data&&(draft?<View style={styles.form}>
      <Field label="动作名称" value={draft.name} set={name=>change({name})} editable={!working}/>
      <Field label="用途说明" value={draft.description} set={description=>change({description})} editable={!working}/>
      <Field label="执行指令" value={draft.prompt} set={prompt=>change({prompt})} multiline editable={!working}/>
      <SettingsChoice label="谁能使用" value={draft.visibility} disabled={working}
        options={[...(!base||base.owner===userId?[{id:'private',name:'仅自己'}]:[]),...(isAdmin(role)?[{id:'public',name:'工作区成员'}]:[])]}
        choose={v=>change({visibility:v as ActionDraft['visibility']})}/>
      <SettingsChoice label="执行对象" value={draft.assignee_type||'none'} disabled={working}
        options={[{id:'none',name:'仅发布评论'},{id:'agent',name:'智能体'},{id:'squad',name:'小队'}]}
        choose={v=>change({assignee_type:v==='none'?'':v as 'agent'|'squad',assignee_id:''})}/>
      {!!draft.assignee_type&&<><ReadStatus {...options} label="可选对象" onRefresh={()=>void options.refresh()}/>
        <SettingsChoice label="选择对象" value={draft.assignee_id} options={options.data??[]} searchable disabled={working||!!options.error}
          choose={id=>change({assignee_id:id})}/></>}
      {!!problem&&<Text style={styles.rowCaption}>{problem}</Text>}
      <View style={styles.actions}><Button title="保存快捷动作" disabled={working||!!problem} onPress={()=>void write.run(async(live,r)=>{
        await saveAction(props,r,draft,base);if(live())close();return '快捷动作已保存。';
      },rows.refresh)}/><Button secondary danger title="取消编辑" disabled={working} onPress={close}/></View>
    </View>:<>
      <Field label="搜索快捷动作" value={search} set={setSearch}/>
      <View style={styles.actions}><Button title="新建快捷动作" icon={Plus} onPress={()=>{setBase(undefined);edit({...blank});}}/>
        <Button secondary icon={archived?ArchiveRestore:Archive} title={archived?'查看启用中':'查看已归档'} onPress={()=>{showArchived(!archived);select('');}}/></View>
      {!list.length&&<EmptyState>{archived?'没有符合条件的已归档动作。':'没有符合条件的快捷动作。'}</EmptyState>}
      {list.map(row=><View key={row.id} style={styles.listRow}>
        <Button title={row.name} secondary expanded={row.id===selected} onPress={()=>select(row.id===selected?'':row.id)}/>
        <Text style={styles.rowCaption}>{row.visibility==='public'?'工作区成员':'仅自己'} · {row.target||'仅发布评论'} · 已用 {row.uses} 次</Text>
        {row.id===selected&&item&&<>
          {!!row.description&&<Text style={styles.body}>{row.description}</Text>}
          <Text selectable style={styles.body}>{row.prompt}</Text>
          {row.missing&&<Text style={styles.rowCaption}>原执行对象已不可用。</Text>}
          {canEditAction(role,userId,row)&&<View style={styles.actions}>
            <Button icon={Pencil} secondary title="编辑动作" disabled={working} onPress={()=>{setBase(row);edit({...row});}}/>
            <Button icon={archived?ArchiveRestore:Archive} title={archived?'恢复动作':'归档动作'} secondary disabled={working}
              onPress={()=>transition(row,archived?'active':'archived')}/>
            <ConfirmAction title="删除动作" prompt={'永久删除“'+row.name+'”？'} disabled={working} run={()=>transition(row,'delete')}/>
          </View>}
        </>}
      </View>)}
    </>)}
    <WriteNotice text={write.notice}/>
  </View>;
}
