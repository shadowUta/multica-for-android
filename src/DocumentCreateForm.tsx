import { useContext, useEffect, useRef, useState } from 'react';
import { AppState, TextInput, View } from 'react-native';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { AuthError } from './auth';
import { createDocumentItem, type DocScope, type DocumentTree } from './documents';
import type { DocJournal } from './documentDrafts';
import { canManageDocuments } from './documentFiles';
import { readPreviewMember } from './workflowPreviews';
import { writeErrorMessage } from './WorkspaceWrite';

export function DocumentCreateForm({ scope, userId, folder, kind, journal, tree, refresh, onBusy, close, created }: {
  scope: DocScope; userId: string; folder: string | null; kind: 'doc' | 'folder'; journal?: DocJournal; tree: DocumentTree;
  refresh: () => void; onBusy: (busy: boolean) => void; close: () => void; created: (id: string, message: string) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const [title, setTitle] = useState('');
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(!journal);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(false);
  const sending = useRef(false);
  const name = title.trim();
  const max = kind === 'doc' ? 300 : 200;
  const matches = kind === 'doc' ? tree.docs.filter(row => row.folder === folder && row.title === name)
    : tree.folders.filter(row => row.parent === folder && row.title === name);
  useEffect(() => {
    live.current = true;
    let active = true;
    if (journal) void journal.read().then(saved => {
      if (!active) return;
      if (saved?.kind === 'createTitle') { setTitle(saved.title); setPending(!!saved.pending); }
      setReady(true);
    }, () => { if (active) setError('本机标题草稿读取失败，请重新打开。'); });
    return () => { live.current = false; active = false; onBusy(false); };
  }, [journal, onBusy]);
  async function submit() {
    if (!ready || pending || sending.current || !name || [...name].length > max) return;
    sending.current = true;
    onBusy(true); setBusy(true); setError('');
    try {
      const viewer = await readPreviewMember(scope.connection, scope.workspace, userId);
      if (!canManageDocuments(viewer.role)) throw new AuthError('forbidden');
      if (!live.current || AppState.currentState !== 'active') return;
      await journal?.write({ kind: 'createTitle', title, pending: true });
      if (!live.current) return;
      setPending(true);
      if (AppState.currentState !== 'active') return;
      const id = await createDocumentItem(scope, kind, name, folder);
      let message = '';
      try { await journal?.write(null); } catch { message = '已创建，本机标题草稿清理失败。'; }
      if (live.current) created(id, message);
    } catch (failure) {
      if (!live.current) return;
      if (failure instanceof AuthError && ['request','forbidden','missing','conflict','rateLimit','signedOut'].includes(failure.kind)) {
        try { await journal?.write({ kind: 'createTitle', title }); setPending(false); }
        catch { setError('本机创建记录保存失败。'); return; }
      }
      if (live.current) { setError(writeErrorMessage(failure)); refresh(); }
    } finally {
      sending.current = false;
      if (live.current) { setBusy(false); onBusy(false); }
    }
  }
  async function clearPending() {
    try { await journal?.write({ kind: 'createTitle', title }); if (live.current) { setPending(false); setError(''); } }
    catch { if (live.current) setError('本机创建记录保存失败。'); }
  }
  async function cancel() {
    try { await journal?.write(null); if (live.current) close(); }
    catch { if (live.current) setError('本机标题草稿清理失败。'); }
  }
  return <View style={styles.form}>
    <Text style={styles.label}>{kind === 'doc' ? '新文档标题' : '新文件夹名称'}</Text>
    <TextInput accessibilityLabel="文档或文件夹名称" {...input} editable={ready && !busy && !pending} value={title}
      onChangeText={value => {
        setTitle(value);
        void journal?.write(value ? { kind: 'createTitle', title: value } : null)
          .catch(() => { if (live.current) setError('本机标题草稿保存失败。'); });
      }} />
    {!!error && <Text accessibilityRole="alert" style={styles.notice}>{error}</Text>}
    {pending && !busy ? <>
      <Text style={styles.body}>上次创建结果待核对。当前目录有 {matches.length} 个同名项目。</Text>
      <Button secondary title="刷新目录核对" onPress={refresh} />
      <Button secondary title="已核对目录，返回修改" onPress={() => void clearPending()} />
      <Button secondary title="返回目录" onPress={close} />
    </> : <>
      <Button title={busy ? '正在创建…' : '确认创建'} disabled={!ready || busy || !name || [...name].length > max} onPress={() => void submit()} />
      <Button secondary danger title="取消创建" disabled={busy} onPress={() => void cancel()} />
    </>}
  </View>;
}
