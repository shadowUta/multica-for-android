import { useCallback, useContext, useImperativeHandle, useState } from 'react';
import { View } from 'react-native';
import { AuthError, object } from './auth';
import { ConfirmAction, Field, useAdminAction, type PanelProps } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { ReadingBody } from './ReadingBody';
import { useRead } from './useRead';
import { adminRequest, catalogItem, detail, manages, type CatalogItem } from './administrationApi';
import { pathId, requiredString, rows } from './workspaces';
import { WriteNotice } from './WorkspaceWrite';
import { useWorkspaceForm } from './useWorkspaceForm';

type Props = PanelProps & { item: CatalogItem; reload: () => void };
type FileDraft = { id?: string; path: string; content: string; revision: number };
type Snapshot = { version: number; name: string; content: string; files: string[]; revision: number };

export function SkillResources(props: Props) {
  const { item, workspace, connection, userId, role, invalidation, reload } = props;
  const { styles } = useContext(ThemeContext);
  const currentId = item.id;
  const root = '/api/skills/' + pathId(currentId);
  const [mode, select] = useState<'files' | 'versions'>();
  const [file, setFile] = useState<FileDraft>();
  const [version, setVersion] = useState<Snapshot>();
  const [generation, refresh] = useState(0);
  const allowed = manages(role, item.creator, userId);
  const action = useAdminAction(props, root + '/' + mode);
  useImperativeHandle(props.panelRef, () => ({ back() {
    if (action.busy) return true;
    if (file || version) { setFile(undefined); setVersion(undefined); return true; }
    if (!mode) return false;
    select(undefined);
    return true;
  } }), [action.busy, file, version, mode]);
  const listed = useRead(useCallback(async () => {
    const path = mode === 'versions' ? '/versions' : '/files?include=metadata';
    const response = rows(await connection.request(root + path, 'GET', workspace.slug));
    return response.map(row => {
      if (row.skill_id !== currentId) throw new AuthError('protocol');
      if (mode === 'versions') {
        if (typeof row.version !== 'number' || !Number.isSafeInteger(row.version) || row.version < 1) throw new AuthError('protocol');
        return { id:pathId(row.id), label:'版本 ' + row.version, version:row.version };
      }
      return { id:pathId(row.id), label:requiredString(row.path) };
    });
  }, [root, mode, currentId, workspace.slug, connection]), 60_000, invalidation + generation, undefined, !!mode);
  function switchMode(next: typeof mode) { select(next); setFile(undefined); setVersion(undefined); }
  async function openFile(id?: string) {
    await action.run(async live => {
      const first = await detail(props, 'skills', currentId);
      let draft: FileDraft = {path:'',content:'',revision:first.revision!};
      if (id) {
        const data=rows(await adminRequest(props,root+'/files?include=content')).find(r=>r.id===id && r.skill_id===currentId);
        if (!data || typeof data.content!=='string') throw new AuthError('missing');
        draft={...draft,id,path:requiredString(data.path),content:data.content};
        if ((await detail(props,'skills',currentId)).revision !== draft.revision) throw new AuthError('conflict');
      }
      if (live()) setFile(draft);
      return '';
    });
  }
  function updated() { setFile(undefined); setVersion(undefined); refresh(i=>i+1); reload(); }
  async function changeFile(file: FileDraft, prepare: () => Promise<() => Promise<void>>, remove=false) {
    await action.run(async (live, actor) => {
      const clear = await prepare();
      const fresh=await detail(props,'skills',currentId);
      if (!manages(actor,fresh.creator,userId) || !live()) throw new AuthError('forbidden');
      if (fresh.revision!==file.revision) throw new AuthError('conflict');
      if (remove) {
        await adminRequest(props,root+'/files/'+pathId(file.id)+'?base_revision='+file.revision,'DELETE');
      } else {
        if (!file.path.trim() || (!file.id && listed.data?.some(row=>row.label===file.path.trim()))) throw new AuthError('conflict');
        const saved=object(await adminRequest(props,root+'/files','PUT',{path:file.path.trim(),content:file.content,base_revision:file.revision}));
        if (saved.skill_id!==currentId || (file.id && saved.id!==file.id) || saved.path!==file.path.trim() || saved.content!==file.content) throw new AuthError('protocol');
      }
      await clear();
      if (live()) updated();
      return remove?'Skill 文件已删除。':'Skill 文件已保存。';
    });
  }
  async function openVersion(number: number) {
    await action.run(async live => {
      const result=object(await adminRequest(props,root+'/versions/'+number));
      if (result.skill_id!==currentId || result.version!==number || typeof result.content!=='string') throw new AuthError('protocol');
      const fresh=await detail(props,'skills',currentId);
      if (live()) setVersion({version:number,name:requiredString(result.name),content:result.content,
        files:rows(result.files).map(row=>requiredString(row.path)),revision:fresh.revision!});
      return '';
    });
  }
  async function restore() {
    if (!version) return;
    await action.run(async (live,actor)=>{
      const fresh=await detail(props,'skills',currentId);
      if (!live() || !manages(actor,fresh.creator,userId)) throw new AuthError('forbidden');
      if (fresh.revision!==version.revision) throw new AuthError('conflict');
      const restored=catalogItem(props,'skills',await adminRequest(props,root+'/versions/'+version.version+'/restore','POST'));
      if (restored.id!==currentId || restored.content!==version.content || restored.name!==version.name) throw new AuthError('protocol');
      if (live()) updated();
      return 'Skill 正文和文件已恢复。';
    });
  }
  return <View style={styles.field}>
    <View style={styles.actions}><Button title="Skill 文件" secondary onPress={()=>switchMode('files')} />
      <Button title="版本历史" secondary onPress={()=>switchMode('versions')} /></View>
    {mode && <><ReadStatus {...listed} label={mode==='files'?'Skill 文件':'历史版本'} onRefresh={()=>void listed.refresh()} />
      {listed.data?.length===0 && <Text style={styles.body}>暂无记录。</Text>}
      {listed.data?.map(row=><Button key={row.id} title={row.label} secondary disabled={action.busy}
        onPress={()=>void (typeof row.version==='number'?openVersion(row.version):openFile(row.id))} />)}
      {mode==='files' && allowed && <Button title="添加 Skill 文件" secondary disabled={action.busy || !listed.data} onPress={()=>void openFile()} />}
      {file && mode==='files' && (allowed ? <SkillFileEditor key={file.id ? 'edit/'+file.id : 'create'} {...props} file={file}
        busy={action.busy} changeFile={changeFile} /> : <View style={styles.field}>
          <Text style={styles.label}>{file.path}</Text><Text style={styles.body} selectable>{file.content}</Text></View>)}
      {version && mode==='versions' && <View style={styles.field}>
        <Text style={styles.label}>{version.name} · 版本 {version.version}</Text>
        {!!version.content && <ReadingBody source={version.content} label="历史版本正文" />}
        {version.files.map(path=><Text key={path} style={styles.rowCaption}>{path}</Text>)}
        {allowed && <ConfirmAction title="恢复版本" prompt={'以版本 '+version.version+' 替换当前正文和文件？'} disabled={action.busy} run={()=>void restore()} />}
      </View>}
    </>}
    <WriteNotice text={action.notice} />
  </View>;
}

function SkillFileEditor(props: Props & {file: FileDraft; busy: boolean;
  changeFile: (file: FileDraft, prepare: () => Promise<() => Promise<void>>, remove?: boolean) => Promise<void>}) {
  const { file, busy } = props;
  const { styles } = useContext(ThemeContext);
  const revision = String(file.revision);
  const form = useWorkspaceForm(props, 'admin.skills/' + props.item.id + '/files/' + (file.id ? 'edit/' + file.id : 'create'),
    {path:file.path, content:file.content, revision});
  const ready = form.ready && !busy;
  const stale = form.value.revision !== revision;
  function save(remove=false) {
    void props.changeFile({...file, ...form.value, revision:Number(form.value.revision)}, async () => {
      const sent = await form.flush();
      return () => form.clear(sent);
    }, remove);
  }
  return <View style={styles.field}>
    {file.id ? <Text style={styles.label}>{file.path}</Text> : <Field label="Skill 文件路径" value={form.value.path} editable={ready}
      set={path=>form.change({path})} />}
    <Field label="文件正文" value={form.value.content} set={content=>form.change({content})} editable={ready} multiline />
    {!!form.error && <Button title={form.error+' 重试'} secondary onPress={form.retry} />}
    {stale && <><Text style={styles.notice}>Skill 已更新。当前服务端文件正文如下。</Text>
      <Text style={styles.body} selectable>{file.content || '（空）'}</Text>
      <Button title="已核对最新文件，保留我的修改" secondary disabled={!ready} onPress={()=>form.change({revision})} /></>}
    <Button title="保存文件" disabled={!ready || stale || !!form.error || !form.value.path.trim()} onPress={()=>save()} />
    {file.id && <ConfirmAction title="删除文件" prompt={'删除 '+file.path+'？'} disabled={!ready || stale || !!form.error} run={()=>save(true)} />}
  </View>;
}
