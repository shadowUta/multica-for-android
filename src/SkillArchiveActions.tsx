import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { ConfirmAction, type PanelProps } from './AdminForm';
import { discardAttachment, pickAttachment } from './attachmentSelection';
import { AuthError, type PickedAttachment, type SkillConflictStrategy } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { isAdmin, type CatalogItem } from './administrationApi';
import { saveSkillZip } from './saveSkillZip';
import { importArchive, readArchive, setSkillBinding, skillAgentDirectory, validArchive, verifyArchive, type ArchiveConflict, type Binding } from './teamSkills';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

export function SkillArchiveImport(props: PanelProps & { onOpen: (id:string) => void }) {
  const {styles} = useContext(ThemeContext);
  const [file,setFile] = useState<PickedAttachment>();
  const [conflict,setConflict] = useState<ArchiveConflict>();
  const [unconfirmed,setUnconfirmed] = useState(false);
  const selected = useRef<PickedAttachment|undefined>(undefined);
  const transfer = useRef<AbortController|undefined>(undefined);
  const action = useWorkspaceWrite(JSON.stringify([props.origin,props.workspace.id,props.userId]));
  useEffect(()=>()=>{ transfer.current?.abort(); if(selected.current) discardAttachment(selected.current); },[props.origin,props.workspace.id,props.userId]);
  function release() {
    if (selected.current) discardAttachment(selected.current);
    selected.current = undefined;
    setFile(undefined);
    setConflict(undefined);
  }
  function pick() {
    void action.run(async live=>{
      const controller = new AbortController();
      transfer.current = controller;
      const next = await pickAttachment(controller.signal);
      if (!next) return '';
      if (!live() || !validArchive(next)) {
        discardAttachment(next);
        return '请选择不超过 16 MiB 的 .zip 或 .skill 文件。';
      }
      release();
      selected.current = next;
      setFile(next);
      setUnconfirmed(false);
      return '';
    });
  }
  function send(strategy: SkillConflictStrategy) {
    if (!file) return;
    void action.run(async live=>{
      const controller = new AbortController();
      transfer.current = controller;
      try {
        const result = await importArchive(props,file,strategy,conflict,controller.signal,live);
        if (!live()) return '';
        if (result.kind === 'conflict') { setConflict(result.existing); return ''; }
        release();
        props.onOpen(result.id);
        return '';
      } catch (error) {
        if (live() && (!(error instanceof AuthError) || ['network','protocol','server','redirect'].includes(error.kind))) {
          release();
          setUnconfirmed(true);
          return '导入结果待核对。请先刷新 Skill 列表查看，再决定是否重新选择文件。';
        }
        throw error;
      }
    });
  }
  return <View style={styles.field}>
    <Button title="选择 Skill 压缩包" secondary disabled={action.busy} onPress={pick} />
    {file && <><Text style={styles.label}>{file.name}</Text>
      <Text style={styles.rowCaption}>{Math.ceil(file.size / 1024)} KiB · 导入至 {props.workspace.name}</Text>
      {conflict ? <><Text style={styles.body}>工作区已有同名 Skill「{conflict.name}」。</Text>
        <Button secondary title="打开已有 Skill" disabled={action.busy} onPress={()=>{ release(); props.onOpen(conflict.id); }} />
        <Button secondary title="以新名称导入" disabled={action.busy} onPress={()=>send('rename')} />
        {conflict.overwrite && <ConfirmAction title="覆盖已有 Skill" prompt="归档中的正文和文件将替换已有版本。" disabled={action.busy} run={()=>send('overwrite')} />}
      </> : <Button title="导入压缩包" disabled={action.busy} onPress={()=>send('fail')} />}
      <Button secondary title="取消导入" disabled={action.busy} onPress={release} /></>}
    {unconfirmed && <Text style={styles.rowCaption}>本机已停止提交此文件。</Text>}
    <WriteNotice text={action.notice} />
  </View>;
}

export function SkillArchiveExport(props: PanelProps & {item: CatalogItem}) {
  const {workspace,connection,userId,item} = props;
  const controller = useRef<AbortController|undefined>(undefined);
  const action = useWorkspaceWrite(JSON.stringify([props.origin,workspace.id,userId,item.id]));
  useEffect(()=>()=>controller.current?.abort(),[connection,workspace.id,userId,item.id]);
  return <><Button title="导出 ZIP" secondary disabled={action.busy} onPress={()=>void action.run(async live=>{
    const abort = new AbortController();
    controller.current = abort;
    const archive = await readArchive(props,item.id);
    if (!live() || archive.revision !== item.revision) throw new AuthError('conflict');
    const saved = await saveSkillZip(archive,()=>verifyArchive(props,item.id,archive.revision),abort.signal);
    return saved ? '已保存 Skill 正文与附属文件。' : '';
  })} /><WriteNotice text={action.notice} /></>;
}

export function SkillAvailability(props: PanelProps & {item: CatalogItem}) {
  const {styles} = useContext(ThemeContext);
  const {workspace,connection,userId,invalidation,item,role} = props;
  const read = useForegroundRead(useCallback(()=>skillAgentDirectory({workspace,connection,userId},item.id),
    [workspace,connection,userId,item.id]),60_000,invalidation);
  const action = useWorkspaceWrite(JSON.stringify([props.origin,workspace.id,userId,item.id,'assign']));
  const [expanded,setExpanded] = useState(false);
  const states = {enabled:'已启用',disabled:'已停用',unassigned:'未分配'};
  return <View style={styles.field}>
    <Text style={styles.rowCaption}>可见范围 · {workspace.name} 工作区技能库</Text>
    <Button secondary title={expanded?'收起智能体分配':'查看智能体分配'} onPress={()=>setExpanded(!expanded)} />
    {expanded && <><ReadStatus {...read} label="智能体分配" onRefresh={()=>void read.refresh()} />
      {read.data?.length===0 && <Text style={styles.body}>没有可见的智能体。</Text>}
      {read.data?.map(agent=>{
        const mayEdit = isAdmin(role) || (role==='member' && agent.owner===userId);
        if (!mayEdit && agent.binding==='unassigned') return null;
        const change = (next:Binding) => void action.run(async live=>{
          await setSkillBinding(props,item.id,agent.id,agent.binding,next,live);
          return '已更新 '+agent.name+' 的 Skill 分配。';
        },read.refresh);
        return <View key={agent.id} style={styles.detailSection}><Text style={styles.label}>{agent.name}</Text>
          <Text style={styles.rowCaption}>{states[agent.binding]}</Text>
          {mayEdit && (agent.binding==='unassigned' ? <Button secondary title="分配并启用" disabled={action.busy || agent.restricted} onPress={()=>change('enabled')} /> :
            <><Button secondary title={agent.binding==='enabled'?'停用此 Skill':'启用此 Skill'} disabled={action.busy} onPress={()=>change(agent.binding==='enabled'?'disabled':'enabled')} />
              <ConfirmAction title="解除分配" prompt={'从 '+agent.name+' 移除此 Skill？工作区仍保留技能文件。'} disabled={action.busy} run={()=>change('unassigned')} /></>)}
        </View>;
      })}<WriteNotice text={action.notice} /></>}
  </View>;
}
