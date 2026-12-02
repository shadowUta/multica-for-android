import { useCallback, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { AppState, TextInput, View } from 'react-native';
import Folder from 'lucide-react-native/icons/folder';
import Pencil from 'lucide-react-native/icons/pencil';
import FolderInput from 'lucide-react-native/icons/folder-input';
import Trash2 from 'lucide-react-native/icons/trash-2';
import { AuthError } from './auth';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { canDeleteDocumentEntry, changeDocumentEntry, folderPath, type DirectoryEntry, type FileOperation } from './documentFiles';
import type { DocScope, DocumentTree } from './documents';
import { useRead } from './useRead';
import { writeErrorMessage } from './WorkspaceWrite';

export function DocumentFileActions({ scope, userId, role, entry, tree, nonempty, close, refresh, done, ref }: {
  scope: DocScope; userId: string; role: string; entry: DirectoryEntry; tree: DocumentTree; nonempty: boolean;
  close: () => void; refresh: () => void; done: (message: string) => void; ref?: Ref<{ back: () => boolean }>;
}) {
  const { styles } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle(styles.input);
  const [page, setPage] = useState<'menu' | 'delete' | 'rename' | 'move'>('menu');
  const [title, setTitle] = useState(entry.title);
  const [destination, setDestination] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const sending = useRef(false);
  const canDelete = useRead(useCallback(() => canDeleteDocumentEntry(scope, userId, role, entry),
    [scope, userId, role, entry]));
  const folder = entry.kind === 'folder';
  const kind = folder ? '文件夹' : '文档';
  const name = entry.title || '无标题文档';
  const parents = folderPath(tree, destination);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  function back() {
    if (sending.current) return true;
    if (page === 'move' && parents.length) setDestination(parents.at(-1)?.parent ?? null);
    else if (page !== 'menu') { setPage('menu'); setNotice(''); }
    else close();
    return true;
  }
  useImperativeHandle(ref, () => ({ back }));
  async function submit(operation: FileOperation) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setNotice('');
    try {
      await changeDocumentEntry(scope, userId, entry, operation, () => live.current && AppState.currentState === 'active');
      if (live.current) done(operation.kind === 'delete' ? `已删除${kind}「${name}」。` :
        operation.kind === 'rename' ? '名称已更新。' : '已移至所选目录。');
    } catch (error) {
      if (live.current) {
        setNotice(error instanceof AuthError && error.kind === 'conflict'
          ? '目录或内容已经更改，请返回目录核对。' : writeErrorMessage(error));
        refresh();
      }
    } finally {
      sending.current = false;
      if (live.current) setBusy(false);
    }
  }
  return <View style={styles.form}>
    <Text accessibilityRole="header" style={styles.name}>{name}</Text>
    <Text style={styles.rowCaption}>{kind}</Text>
    {page === 'menu' && <>
      <Button secondary title="重命名" icon={Pencil} onPress={() => setPage('rename')} />
      <Button secondary title="移动到文件夹" icon={FolderInput} onPress={() => setPage('move')} />
      {canDelete.data && !canDelete.error && <Button danger secondary title={`删除${kind}`} icon={Trash2}
        disabled={nonempty} onPress={() => setPage('delete')} />}
      {nonempty && canDelete.data && <Text style={styles.rowCaption}>请先移出文件夹里的所有项目，再删除文件夹。</Text>}
      {!!canDelete.error && <Button secondary title="重新检查删除权限" onPress={() => void canDelete.refresh()} />}
    </>}
    {page === 'rename' && <>
      <Text style={styles.label}>新名称</Text>
      <TextInput accessibilityLabel="新名称" value={title} onChangeText={setTitle} editable={!busy} {...input} />
      <Button title="保存名称" disabled={busy || !title.trim() || title.trim() === entry.title || [...title.trim()].length > (folder ? 200 : 300)}
        onPress={() => void submit({ kind: 'rename', title })} />
    </>}
    {page === 'move' && <>
      <Text style={styles.label}>目标目录</Text>
      <Text style={styles.body}>{['工作区文档', ...parents.map(parent => parent.title)].join(' / ')}</Text>
      {parents.length > 0 && <Button secondary title="上一级目标目录" disabled={busy} onPress={back} />}
      {tree.folders.filter(child => child.parent === destination && (!folder || child.id !== entry.id))
        .map(child => <Button key={child.id} icon={Folder} secondary title={child.title} disabled={busy}
          onPress={() => setDestination(child.id)} />)}
      <Button title="移动到这里" disabled={busy || destination === entry.parent} onPress={() => void submit({ kind: 'move', parent: destination })} />
    </>}
    {page === 'delete' && <>
      <Text style={styles.body}>{folder ? `删除空文件夹「${name}」？` :
        `删除文档「${name}」及全部历史版本？删除后无法撤销。`}</Text>
      <Button danger title={`确认删除${kind}`} disabled={busy || nonempty || !canDelete.data || !!canDelete.error}
        onPress={() => void submit({ kind: 'delete' })} />
    </>}
    {!!notice && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
    <Button title="返回目录" secondary disabled={busy} onPress={close} />
  </View>;
}
