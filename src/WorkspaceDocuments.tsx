import { useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { AppState, ScrollView, TextInput, View } from 'react-native';
import FilePlus from 'lucide-react-native/icons/file-plus';
import FolderPlus from 'lucide-react-native/icons/folder-plus';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { DirectoryPath, DocumentDirectory } from './DocumentDirectory';
import { DocumentFileActions } from './DocumentFileActions';
import { DocumentCreateForm } from './DocumentCreateForm';
import { canManageDocuments, type DirectoryEntry } from './documentFiles';
import { readPreviewMember } from './workflowPreviews';
import { joinDocumentLive, type LiveState } from './documentLive';
import { DocumentEdits } from './DocumentEdits';
import { DocumentActivity } from './DocumentActivity';
import { documentDrafts, type BodyDraft as Draft, type DocJournal, type ReplacementDraft } from './documentDrafts';
import type { SessionStorage } from './session';
import { loadDocumentTree, readDocument, saveDocument, type DocScope, type DocumentBody } from './documents';
import { ReadingBody } from './ReadingBody';
import { isAccessError, useRead } from './useRead';
import { writeErrorMessage } from './WorkspaceWrite';

export type DocumentNavigation = { back: () => boolean };
type Props = DocScope & { origin: string; userId: string; invalidation: number; ref?: Ref<DocumentNavigation>;
  storageFor?: (key: string) => SessionStorage; initialEntry?: {kind:'doc'|'folder';id:string}; onReturnSearch?:()=>void };
const fresh = (base: DocumentBody): Draft => ({ base, title: base.title, content: base.content });
const dirty = (draft: Draft) => draft.title !== draft.base.title || draft.content !== draft.base.content;

export function WorkspaceDocuments(props: Props) {
  return <DocumentBrowser key={JSON.stringify([props.origin, props.userId, props.workspace.id, props.workspace.slug])} {...props} />;
}
function DocumentBrowser({ connection, workspace, userId, origin, invalidation, ref, storageFor, initialEntry, onReturnSearch }: Props) {
  const scope = useMemo(() => ({ workspace, connection }), [workspace, connection]);
  const { styles } = useContext(ThemeContext);
  const [folder, setFolder] = useState<string | null>(initialEntry?.kind==='folder'?initialEntry.id:null);
  const [doc, setDoc] = useState(initialEntry?.kind==='doc'?initialEntry.id:'');
  const journal = useMemo(() => doc && storageFor ? documentDrafts(storageFor, origin, userId, workspace.id, doc) : undefined,
    [storageFor, origin, userId, workspace.id, doc]);
  const [create, setCreate] = useState<'doc' | 'folder'>();
  const [selected, setSelected] = useState<DirectoryEntry>();
  const actions = useRef<DocumentNavigation>(null);
  const titleJournal = useMemo(() => create && storageFor
    ? documentDrafts(storageFor, origin, userId, workspace.id, JSON.stringify(['create', create, folder])) : undefined,
    [create, folder, origin, userId, workspace.id, storageFor]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [discard, setDiscard] = useState(false);
  const edited = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = useCallback(() => loadDocumentTree(scope), [scope]);
  const tree = useRead(load, 45_000, invalidation);
  const member = useRead(useCallback(() => readPreviewMember(connection, workspace, userId), [connection, workspace, userId]),
    45_000, invalidation);
  const writable = !member.error && !tree.error && canManageDocuments(member.data?.role);
  useEffect(() => {
    if (isAccessError(tree.error) || isAccessError(member.error) || (member.data && !canManageDocuments(member.data.role))) {
      setSelected(undefined); setCreate(undefined); setNotice('');
    }
  }, [tree.error, member.error, member.data]);
  const group = tree.data?.folders.find((item) => item.id === folder);
  useEffect(() => {
    if (!selected || !tree.data || tree.error) return;
    const latest = selected.kind === 'folder' ? tree.data.folders.find(item => item.id === selected.id)
      : tree.data.docs.find(item => item.id === selected.id);
    if (!latest || latest.title !== selected.title || latest.updatedAt !== selected.updatedAt ||
        ('folder' in latest ? latest.folder !== selected.parent || latest.revision !== selected.revision : latest.parent !== selected.parent)) {
      setSelected(undefined);
      setNotice('目录已更新，请重新选择要操作的项目。');
    }
  }, [selected, tree.data, tree.error]);
  function changeFolder(next: string | null) {
    setFolder(next); setCreate(undefined); setSelected(undefined); setNotice('');
  }
  const searchRoot = !!initialEntry && (doc ? initialEntry.kind==='doc' && doc===initialEntry.id :
    initialEntry.kind==='folder' && folder===initialEntry.id);
  function closeDocument() {
    if (searchRoot && onReturnSearch) onReturnSearch(); else setDoc('');
  }
  const back = () => {
    if (busy) return true;
    if (doc) {
      if (edited.current) { setDiscard(true); return true; }
      closeDocument(); return true;
    }
    if (actions.current?.back()) return true;
    if (selected) { setSelected(undefined); return true; }
    if (create) { setCreate(undefined); return true; }
    if (searchRoot && onReturnSearch) {onReturnSearch();return true;}
    if (folder) { changeFolder(group?.parent ?? null); return true; }
    return false;
  };
  useImperativeHandle(ref, () => ({ back }));
  function refreshDirectory() {
    void tree.refresh();
    void member.refresh();
  }
  function openEntry(item: DirectoryEntry) {
    if (item.kind === 'folder') changeFolder(item.id);
    else { setNotice(''); setDoc(item.id); }
  }
  const inDirectory = !!tree.data && (!folder || !!group);
  const showActions = inDirectory && !!selected && writable;
  const showCreate = inDirectory && !!create && writable;
  return <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}
    keyboardShouldPersistTaps="handled">
    {doc ? <>
      <Button title={searchRoot?'返回搜索结果':'返回文档目录'} secondary onPress={back} />
      {!!notice && <Text style={styles.notice}>{notice}</Text>}
      {discard && <View style={styles.field}><Text style={styles.notice}>当前编辑有未保存的内容。</Text>
        <Button secondary title="继续编辑文档" onPress={() => setDiscard(false)} />
        <Button danger title="放弃修改并返回" onPress={() => {
          void (journal?.write(null) ?? Promise.resolve()).then(() => {
            if (live.current) { edited.current = false; setDiscard(false); closeDocument(); }
          }, () => { if (live.current) setNotice('无法清除本机草稿，请重试。'); });
        }} /></View>}
      {!isAccessError(tree.error) && <DocumentDetail key={doc} scope={scope} origin={origin} userId={userId} id={doc}
        invalidation={invalidation} edited={edited} journal={journal} afterSave={tree.refresh} canEdit={writable} />}
      {isAccessError(tree.error) && <ReadStatus {...tree} onRefresh={() => void tree.refresh()} />}
    </> : <>
      <ReadStatus {...tree} heading={group?.title ?? '工作区文档'} label="文档目录" onRefresh={refreshDirectory} />
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
      {tree.data && folder && !selected && !create && <DirectoryPath tree={tree.data} folder={folder} open={changeFolder} />}
      {folder && !selected && !create && <Button secondary title={searchRoot?'返回搜索结果':'返回上级目录'} onPress={back} />}
      {folder && tree.data && !group && <Text style={styles.rowCaption}>该文件夹已移除。</Text>}
      {showActions && selected && member.data && tree.data && <DocumentFileActions ref={actions}
        scope={scope} userId={userId} role={member.data.role} entry={selected} tree={tree.data}
        nonempty={selected.kind === 'folder' && (tree.data.docs.some(item => item.folder === selected.id) ||
          tree.data.folders.some(item => item.parent === selected.id))}
        close={() => setSelected(undefined)} refresh={refreshDirectory}
        done={message => { setSelected(undefined); setNotice(message); void tree.refresh(); }} />}
      {showCreate && create && tree.data && <DocumentCreateForm key={create} scope={scope} userId={userId} folder={folder} kind={create}
        journal={titleJournal} tree={tree.data} refresh={refreshDirectory} onBusy={setBusy}
        close={() => setCreate(undefined)} created={(id, message) => {
          setCreate(undefined); setNotice(message); void tree.refresh();
          if (create === 'doc') setDoc(id); else setFolder(id);
        }} />}
      {inDirectory && tree.data && !showActions && !showCreate && <>
        {writable && <View style={styles.actions}>
          <Button secondary icon={FilePlus} title="新建文档" onPress={() => { setNotice(''); setCreate('doc'); }} />
          <Button secondary icon={FolderPlus} title="新建文件夹" onPress={() => { setNotice(''); setCreate('folder'); }} />
        </View>}
        {!!member.error && <ReadStatus {...member} label="文档操作权限" onRefresh={() => void member.refresh()} />}
        <DocumentDirectory tree={tree.data} folder={folder} onOpen={openEntry}
          onActions={writable ? item => { setNotice(''); setSelected(item); } : undefined} />
      </>}
    </>}
  </ScrollView>;
}

function DocumentDetail({ scope, origin, userId, id, invalidation, edited, afterSave, journal, canEdit }: {
  scope: DocScope; origin: string; userId: string; id: string; invalidation: number; edited: { current: boolean };
  afterSave: () => Promise<unknown>; journal?: DocJournal; canEdit: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const load = useCallback(() => readDocument(scope, id), [scope, id]);
  const snapshot = useRead(load, 30_000, invalidation);
  return <><ReadStatus {...snapshot} label="文档" onRefresh={() => void snapshot.refresh()} />
    {snapshot.data && (canEdit && !snapshot.error ? <DocumentEditor scope={scope} origin={origin} userId={userId} doc={snapshot.data}
      refresh={snapshot.refresh} edited={edited} journal={journal} afterSave={afterSave} /> : <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.name}>{snapshot.data.title || '无标题文档'}</Text>
      <Text style={styles.rowCaption}>只读 · 修订 {snapshot.data.revision}</Text>
      {!!snapshot.data.content && <ReadingBody label="文档正文" source={snapshot.data.content} item={'doc:' + id} />}
      {!snapshot.error && <DocumentActivity scope={scope} doc={snapshot.data} userId={userId} canWrite={false} refresh={snapshot.refresh}/>}
    </View>)}</>;
}

function DocumentEditor({ scope, origin, userId, doc, refresh, afterSave, edited, journal }: {
  scope: DocScope; origin: string; userId: string; doc: DocumentBody; afterSave: () => Promise<unknown>;
  refresh: () => Promise<{ data: DocumentBody } | { error: string } | undefined>; edited: { current: boolean }; journal?: DocJournal;
}) {
  const { styles } = useContext(ThemeContext);
  const titleInput = useWorkspaceTextStyle(styles.input);
  const bodyInput = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [draft, setDraft] = useState<Draft>();
  const [conflict, setConflict] = useState<DocumentBody>();
  const [merge, setMerge] = useState<Draft>();
  const [state, setState] = useState<LiveState>('connecting');
  const [peers, setPeers] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [session, setSession] = useState(0);
  const [partial, setPartial] = useState(false);
  const [replacement, setReplacement] = useState<ReplacementDraft>();
  const [loaded, setLoaded] = useState(!journal);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [localError, setLocalError] = useState('');
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const live = useRef(false);
  const working = useRef(false);
  const localRecord = useRef<Parameters<DocJournal['write']>[0]>(null);
  const current = useRef(draft);
  const shown = useRef(doc);
  if (doc.revision >= shown.current.revision) shown.current = doc;
  function persist(value: Parameters<DocJournal['write']>[0]) {
    localRecord.current = value;
    if (!journal) return;
    void journal.write(value).then(() => { if (live.current) setLocalError(''); },
      () => { if (live.current) setLocalError('本机草稿保存失败，请重新保存。'); });
  }
  function change(value?: Draft) {
    current.current = value; setDraft(value); edited.current = !!value && dirty(value);
    persist(value && dirty(value) ? { kind: 'body', draft: value } : null);
  }
  function changeMerge(value: Draft) {
    if (current.current) persist({ kind: 'body', draft: current.current, merge: value });
    setMerge(value);
  }
  useEffect(() => {
    if (!journal) return;
    let active = true;
    setLoaded(false);
    void journal.read().then((saved) => {
      if (!active) return;
      if (saved?.kind === 'body') {
        const remote = shown.current;
        if (remote.title === saved.draft.title.trim() && remote.content === saved.draft.content) persist(null);
        else {
          current.current = saved.draft; setDraft(saved.draft); edited.current = true;
          if (remote.revision !== saved.draft.base.revision || saved.merge) {
            setConflict(remote);
            if (saved.merge) setMerge(saved.merge);
          }
          setPaused(true); setNotice('已恢复此文档的本机草稿。');
        }
      } else if (saved?.kind === 'replace') {
        setReplacement(saved); setPartial(true); edited.current = true;
      }
      setLocalError(''); setLoaded(true);
    }, () => { if (active) setLocalError('本机草稿读取失败。'); });
    return () => { active = false; };
  }, [journal, loadAttempt]);
  useLayoutEffect(() => {
    live.current = true;
    const sub = AppState.addEventListener('change', (value) => setForeground(value === 'active'));
    return () => { live.current = false; edited.current = false; sub.remove(); };
  }, [edited]);
  useEffect(() => {
    if (!foreground) { setState('offline'); setPeers([]); return; }
    return joinDocumentLive(scope, origin, doc.id, userId, {
      status: setState, peers: setPeers, updated: () => { void refresh(); }, denied: () => { void refresh(); },
    });
  }, [scope, origin, doc.id, userId, refresh, session, foreground]);
  useEffect(() => {
    if (current.current && !dirty(current.current) && doc.revision > current.current.base.revision) change(fresh(doc));
  }, [doc]);
  async function save(value: Draft) {
    if (!live.current || AppState.currentState !== 'active' || working.current || !dirty(value)) return;
    working.current = true; setBusy(true); setNotice('');
    try {
      const saved = await saveDocument(scope, value.base, value);
      if (!live.current) return;
      shown.current = saved;
      const newer = current.current;
      if (newer === value || !newer) change(fresh(saved));
      else if ((saved.content !== value.content && newer.content !== value.content) ||
               (saved.title !== value.title.trim() && newer.title !== value.title)) setConflict(saved);
      else change({ base: saved, title: newer.title === value.title ? saved.title : newer.title,
        content: newer.content === value.content ? saved.content : newer.content });
      setPaused(false); setNotice('已保存至修订 ' + saved.revision);
      void refresh(); void afterSave();
    } catch (error) {
      if (!live.current) return;
      setPaused(true); setNotice(writeErrorMessage(error));
      const latest = await refresh();
      if (!live.current) return;
      if (latest && 'data' in latest && (error instanceof AuthError && error.kind === 'conflict' ||
          latest.data.revision > value.base.revision)) {
        if (latest.data.title === value.title.trim() && latest.data.content === value.content && current.current === value) {
          change(fresh(latest.data)); setPaused(false); setNotice('已从服务核对本次保存。');
        } else setConflict(latest.data);
      }
    } finally {
      working.current = false; if (live.current) setBusy(false);
    }
  }
  useEffect(() => {
    if (!foreground || state !== 'live' || !draft || !dirty(draft) || busy || paused || conflict) return;
    const timer = setTimeout(() => { if (current.current === draft) void save(draft); }, 800);
    return () => clearTimeout(timer);
  }, [draft, state, foreground, paused, busy, conflict]);
  return <View style={styles.field}>
    <Text accessibilityRole="header" style={styles.name}>{shown.current.title || '无标题文档'}</Text>
    <Text style={styles.rowCaption}>{state === 'live' ? '实时协作已连接' : state === 'connecting' ? '正在连接实时协作…' :
      state === 'disabled' ? '此服务使用按修订保存' : '实时协作已断开，可手动保存'} · 修订 {shown.current.revision}</Text>
    {!!peers.length && <Text style={styles.body}>协作者 · {peers.join('、')}</Text>}
    {state === 'offline' && <Button secondary title="重连实时协作" onPress={() => setSession(session + 1)} />}
    {!!localError && <Text style={styles.notice}>{localError}</Text>}
    {loaded && !!localError && <Button secondary title="重存本机草稿" onPress={() => persist(localRecord.current)} />}
    {!loaded ? <Button secondary title="重新读取本机草稿" onPress={() => setLoadAttempt(loadAttempt + 1)} /> : !draft ? <>
      {shown.current.content ? <ReadingBody label="文档正文" source={shown.current.content} item={'doc:' + doc.id} /> :
        <Text style={styles.body}>暂无正文。</Text>}
      {!partial && <Button secondary title="编辑文档" onPress={() => { change(fresh(shown.current)); setNotice(''); }} />}
      {!partial && <DocumentActivity scope={scope} doc={shown.current} userId={userId} canWrite
        refresh={()=>Promise.all([refresh(),afterSave()])} />}
      <DocumentEdits scope={scope} doc={shown.current} recovered={replacement} onDraft={persist}
        onDirty={(value) => { setPartial(value); if (!value) setReplacement(undefined); edited.current = value; }}
        onRefresh={() => { void refresh(); }} onUpdate={(value) => { shown.current = value; void refresh(); void afterSave(); }} />
    </> : conflict ? <>
      <Text style={styles.notice}>服务器已有其他修改。你的草稿已保留，请对照后合并。</Text>
      <Text style={styles.label}>我的草稿 · {draft.title}</Text><Text selectable style={styles.body}>{draft.content}</Text>
      <Text style={styles.label}>服务器修订 {conflict.revision} · {conflict.title}</Text>
      <Text selectable style={styles.body}>{conflict.content}</Text>
      {merge ? <>
        <TextInput accessibilityLabel="合并后的标题" {...titleInput} value={merge.title} onChangeText={(title) => changeMerge({ ...merge, title })} />
        <TextInput accessibilityLabel="合并后的正文" {...bodyInput} multiline value={merge.content} onChangeText={(content) => changeMerge({ ...merge, content })} />
        <Button title="采用已核对的合并稿" onPress={() => { change(merge); setMerge(undefined); setConflict(undefined); setPaused(true); }} />
      </> : <Button title="对照并合并" secondary onPress={() => changeMerge(fresh(conflict))} />}
    </> : <>
      <TextInput accessibilityLabel="文档标题" {...titleInput} value={draft.title} onChangeText={(title) => change({ ...draft, title })} />
      <TextInput accessibilityLabel="文档正文" {...bodyInput} multiline value={draft.content} onChangeText={(content) => change({ ...draft, content })} />
      <Button title={busy ? '正在保存文档…' : '保存文档'} disabled={busy || !dirty(draft)} onPress={() => void save(draft)} />
      {!dirty(draft) && <Button secondary title="完成编辑" disabled={busy} onPress={() => change(undefined)} />}
    </>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </View>;
}
