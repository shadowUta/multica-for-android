import {useCallback,useContext,useState} from 'react';
import {View} from 'react-native';
import {AuthError} from './auth';
import {Button,EmptyState,ReadStatus,Text,ThemeContext} from './controls';
import {projectRights} from './projectOperationsApi';
import {ProjectInput,useProjectAction,type OperationPanelProps} from './ProjectOperationControls';
import {changeProjectResource,projectResources,resourceAddress,resourceFields,resourceMachines,type ProjectResource,type ResourceFields} from './projectResourcesApi';
import {useForegroundRead} from './useForegroundRead';
import {WriteNotice} from './WorkspaceWrite';

type Editing = {base?:ProjectResource; fields:ResourceFields};
type Props = OperationPanelProps;
function ResourceEditor({scope,edit,set,disabled,save,cancel,invalidation}: Pick<Props,'scope'|'invalidation'> & {
  edit:Editing;set:(value:Editing)=>void;disabled:boolean;save:()=>void;cancel:()=>void;
}) {
  const {styles} = useContext(ThemeContext);
  const fields = edit.fields;
  const update = (change:Partial<ResourceFields>) => set({...edit,fields:{...fields,...change}});
  const read = useCallback(() => fields.kind === 'local_directory' ? resourceMachines(scope) : Promise.resolve([]),[scope,fields.kind]);
  const machines = useForegroundRead(read,30_000,invalidation);
  const selected = machines.data?.find(m => m.id === fields.daemon);
  return <View style={styles.detailSection}><Text style={styles.rowTitle}>{edit.base ? '编辑资源' : '添加资源'}</Text>
    {!edit.base && <View style={styles.actions}>
      <Button title="Git 仓库" secondary={fields.kind !== 'github_repo'} onPress={() => update({kind:'github_repo'})}/>
      <Button title="设备目录" secondary={fields.kind !== 'local_directory'} onPress={() => update({kind:'local_directory'})}/></View>}
    <ProjectInput label="资源名称" value={fields.label} set={label => update({label})}/>
    {fields.kind === 'github_repo' ? <>
      {edit.base && <Text style={styles.rowCaption}>当前仓库 · {resourceAddress(String(edit.base.ref.url ?? ''))}</Text>}
      <ProjectInput label={edit.base ? '替换仓库地址' : '仓库地址'} value={fields.address} set={address => update({address})}
        placeholder={edit.base ? '留空保留当前地址' : 'HTTPS 或 SSH 地址'}/>
      <ProjectInput label="默认分支" value={fields.branch} set={branch => update({branch})}/>
      <ProjectInput label="检出分支、标签或提交" value={fields.ref} set={ref => update({ref})}/>
    </> : <>
      <ReadStatus {...machines} label="可用设备" onRefresh={() => void machines.refresh()}/>
      <View style={styles.actions}>{machines.data?.map(m => <Button key={m.id} title={(m.id === fields.daemon ? '已选 · ' : '') + m.name}
        secondary={m.id !== fields.daemon} onPress={() => update({daemon:m.id,mode:'in_place'})}/>)}</View>
      {!machines.data?.length && <Text style={styles.rowCaption}>需要一台已注册且当前账号可用的运行设备。</Text>}
      <ProjectInput label="设备上的绝对目录" value={fields.directory} set={directory => update({directory})}/>
      <Text style={styles.rowCaption}>运行设备在任务开始时检查这个目录。工作树模式需要该目录是 Git 仓库。</Text>
      <View style={styles.actions}><Button secondary={fields.mode !== 'in_place'} title="原目录运行" onPress={() => update({mode:'in_place'})}/>
        <Button secondary={fields.mode !== 'worktree'} title="独立工作树" disabled={!selected?.worktree} onPress={() => update({mode:'worktree'})}/></View>
    </>}
    <ProjectInput label="排列位置" number value={String(fields.position ?? '')} set={v => update({position:v === '' ? undefined : Number(v)})}/>
    <View style={styles.actions}><Button title="保存资源" disabled={disabled || (fields.kind === 'github_repo' ? !edit.base && !fields.address.trim() :
      !fields.daemon || !fields.directory.trim())} onPress={save}/><Button secondary title="取消" disabled={disabled} onPress={cancel}/></View>
  </View>;
}
export function ProjectResourcesPanel({scope,id,invalidation,onBusy,onChanged}: Props) {
  const {styles} = useContext(ThemeContext);
  const load = useCallback(async () => {
    const [items,access] = await Promise.all([projectResources(scope,id),projectRights(scope,id)]);
    return {items,editable:access.canEditResources};
  },[scope,id]);
  const read = useForegroundRead(load,20_000,invalidation);
  const action = useProjectAction(id,onBusy);
  const [edit,setEdit] = useState<Editing>();
  const [removing,setRemoving] = useState<ProjectResource>();
  const data = read.data;
  const identify = (r:ProjectResource) => r.label || (r.kind === 'github_repo' ? resourceAddress(String(r.ref.url ?? '')) :
    String(r.ref.label || r.ref.local_path || r.kind));
  const change = (base?:ProjectResource,fields?:ResourceFields) => void action.run(async live => {
    try { await changeProjectResource(scope,id,base,fields,live); }
    catch (err) {
      if (live() && !(err instanceof AuthError && ['request','conflict','rateLimit'].includes(err.kind))) {
        setEdit(undefined); setRemoving(undefined);
      }
      throw err;
    }
    if (live()) { setEdit(undefined); setRemoving(undefined); onChanged(); }
    return fields ? '项目资源已保存。' : '资源已从项目中移除。';
  },read.refresh);
  return <View style={styles.form}><ReadStatus {...read} label="项目资源" onRefresh={() => void read.refresh()}/>
    {data && <>
      {edit && data.editable ? <ResourceEditor scope={scope} invalidation={invalidation} edit={edit} set={setEdit} disabled={action.busy}
        save={() => change(edit.base,edit.fields)} cancel={() => setEdit(undefined)}/> : <>
        {data.editable && <Button title="添加资源" disabled={action.busy} onPress={() => {setRemoving(undefined);setEdit({fields:resourceFields()});}}/>}
        {!data.items.length && <EmptyState>此项目尚未关联仓库或设备目录。</EmptyState>}
        {data.items.map(r => <View key={r.id} style={styles.detailSection}>
          <Text style={styles.rowTitle}>{identify(r)}</Text>
          <Text style={styles.rowCaption}>{r.kind === 'github_repo' ? 'Git 仓库' : r.kind === 'local_directory' ? '设备目录' : r.kind} · 位置 {r.position}</Text>
          {r.kind === 'github_repo' && <Text style={styles.body}>{[r.label && resourceAddress(String(r.ref.url ?? '')),
            r.ref.default_branch_hint && '默认分支 ' + r.ref.default_branch_hint,r.ref.ref && '检出 ' + r.ref.ref].filter(Boolean).join(' · ')}</Text>}
          {r.kind === 'local_directory' && <Text style={styles.body}>{String(r.ref.local_path || '')} · {r.ref.execution_mode === 'worktree' ? '独立工作树' : '原目录运行'}</Text>}
          {data.editable && (removing?.id === r.id ? <><Text style={styles.body}>将「{identify(r)}」从此项目移除？仓库和设备上的文件会保留。</Text>
            <View style={styles.actions}><Button danger title="确认移除资源" disabled={action.busy} onPress={() => change(removing)}/>
              <Button secondary title="取消" disabled={action.busy} onPress={() => setRemoving(undefined)}/></View></> : <View style={styles.actions}>
            {['github_repo','local_directory'].includes(r.kind) && <Button secondary title="编辑资源" accessibilityLabel={'编辑 ' + identify(r)}
              disabled={action.busy} onPress={() => {setRemoving(undefined);setEdit({base:r,fields:resourceFields(r)});}}/>}
            <Button secondary danger title="移除资源" accessibilityLabel={'移除 ' + identify(r)} disabled={action.busy} onPress={() => setRemoving(r)}/></View>)}
        </View>)}</>}
    </>}<WriteNotice text={action.notice}/></View>;
}
