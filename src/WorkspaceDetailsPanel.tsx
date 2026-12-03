import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import Pin from 'lucide-react-native/icons/pin';
import Gauge from 'lucide-react-native/icons/gauge';
import {Field,ConfirmAction} from './AdminForm';
import {fileSizeLabel} from './AttachmentActions';
import {isAdmin, type AdminScope,type Role} from './administrationApi';
import {Button,ReadStatus,Text,ThemeContext} from './controls';
import {leaveWorkspace,pinWorkspace,saveWorkspaceDetails,workspaceDetails,workspaceProblem,workspaceQuotas,type WorkspaceFields} from './workspaceDetails';
import {useRead} from './useRead';
import {useWorkspaceWrite,WriteNotice} from './WorkspaceWrite';

const labels:Record<keyof WorkspaceFields,string>={name:'工作区名称',description:'工作区介绍',context:'给智能体的工作区说明',
  issue_prefix:'议题编号前缀',avatar_url:'工作区图标（表情或图片地址）'};
export function WorkspaceDetailsPanel({role,onChanged,onDeparted,lastOwner,invalidation,...scope}:AdminScope & {
  role:Role;lastOwner:boolean;invalidation:number;onChanged?:()=>void;onDeparted?:()=>void;
}) {
  const {styles}=useContext(ThemeContext);
  const {workspace,connection,userId}=scope;
  const read=useRead(useCallback(()=>workspaceDetails({workspace,connection,userId}),[workspace,connection,userId]),30000,invalidation);
  const [usage,setUsage]=useState(false);
  const quotas=useRead(useCallback(()=>workspaceQuotas({workspace,connection,userId}),[workspace,connection,userId]),60000,invalidation,undefined,usage);
  const [edit,setEdit]=useState<{base:WorkspaceFields;value:WorkspaceFields}>();
  const [danger,setDanger]=useState<'leave'|'delete'>();
  const [typed,setTyped]=useState('');
  const write=useWorkspaceWrite(JSON.stringify([workspace.id,userId]));
  const saved=read.data?.fields;
  const problem=edit && workspaceProblem(edit.value,edit.base);
  const canEdit=isAdmin(role);
  async function refresh(){await read.refresh();onChanged?.();}
  return <View style={styles.form}>
    <ReadStatus {...read} label="工作区资料" onRefresh={()=>void read.refresh()} />
    {saved && !read.error && <>
      {edit && canEdit ? <>
        {(Object.keys(labels) as (keyof WorkspaceFields)[]).map(key=><Field key={key} label={labels[key]} value={edit.value[key]} editable={!write.busy}
          multiline={key==='description'||key==='context'} set={value=>setEdit({...edit,value:{...edit.value,[key]:value}})} />)}
        {edit.value.issue_prefix!==edit.base.issue_prefix && <Text style={styles.body}>前缀将用于所有议题的显示编号。</Text>}
        {!!problem && <Text style={styles.body}>{problem}</Text>}
        <View style={styles.actions}><Button title="保存资料" disabled={write.busy || !!problem} onPress={()=>void write.run(async current=>{
          await saveWorkspaceDetails(scope,edit.base,edit.value);if(current())setEdit(undefined);return '工作区资料已保存。';
        },refresh)} />
          <Button title="取消修改" danger secondary disabled={write.busy} onPress={()=>setEdit(undefined)} /></View>
      </> : <>
        <Text style={styles.name}>{saved.name}</Text>
        {!!saved.description && <Text style={styles.body}>{saved.description}</Text>}
        <Text style={styles.rowCaption}>{workspace.slug}{saved.issue_prefix?' · 议题前缀 '+saved.issue_prefix:''}</Text>
        {!!saved.context && <Text style={styles.body}>{saved.context}</Text>}
        <View style={styles.actions}>
          {canEdit && <Button title="编辑工作区资料" secondary onPress={()=>setEdit({base:saved,value:saved})} />}
          <Button secondary icon={Pin} title={read.data!.pinned?'取消置顶工作区':'置顶工作区'} disabled={write.busy} onPress={()=>void write.run(async()=>{
            await pinWorkspace(scope,!read.data!.pinned);return '置顶设置已保存。';},refresh)} />
        </View>
      </>}
      <Button icon={Gauge} title="容量与名额" secondary expanded={usage} onPress={()=>setUsage(!usage)} />
      {usage && <View style={styles.form}><ReadStatus {...quotas} label="容量与名额" onRefresh={()=>void quotas.refresh()} />
        {!quotas.error && quotas.data?.map(row=>{
          const format=(n:number)=>row.path==='storage-usage'?fileSizeLabel(n):n.toLocaleString();
          return <View key={row.path} style={styles.listRow}><Text style={styles.rowTitle}>{row.label}</Text>
            <Text style={styles.rowCaption}>{!row.available?'服务未提供此项':row.limit==null?
              (row.used==null?'服务未设置限额':'已用 '+format(row.used)): (row.used==null?'上限 '+format(row.limit):format(row.used)+' / '+format(row.limit))}
              {row.pending?' · 待接受邀请 '+row.pending:''}</Text></View>;
        })}</View>}
      <View style={styles.actions}>{!lastOwner && <Button title="退出工作区" danger secondary onPress={()=>{setDanger('leave');setTyped('');}} />}
        {role==='owner' && <Button title="删除整个工作区" danger secondary onPress={()=>{setDanger('delete');setTyped('');}} />}</View>
      {danger && <View style={styles.field}>
        <Text style={styles.body}>{danger==='delete'?'删除工作区将永久移除其中的项目、议题和成员数据。':'退出后，将失去这个工作区的访问权限。'}</Text>
        <Field label={'输入工作区名称“'+saved.name+'”确认'} value={typed} set={setTyped} />
        <ConfirmAction title={danger==='delete'?'永久删除工作区':'退出此工作区'} disabled={typed!==saved.name || write.busy}
          prompt="请核对上方的工作区名称。" run={()=>void write.run(async current=>{
            await leaveWorkspace(scope,danger==='delete',typed); if(current()){onChanged?.();onDeparted?.();}return '操作已完成。';})} />
        <Button secondary danger title="取消" disabled={write.busy} onPress={()=>setDanger(undefined)} />
      </View>}
    </>}
    <WriteNotice text={write.notice} />
  </View>;
}
