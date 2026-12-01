import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { attachmentSizeLimit, AuthError, type PickedAttachment } from './auth';
import { discardAttachment, pickAttachments } from './attachmentSelection';
import { fileSizeLabel } from './AttachmentActions';
import { Button, Text, ThemeContext } from './controls';
import { readPreviewMember } from './workflowPreviews';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function IssueAttachmentUpload({ connection, workspace, issueId, identifier, userId, verify, refresh, disabled }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; identifier: string; userId: string;
  verify: () => Promise<void>; refresh: () => Promise<unknown>; disabled: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const readMember = useCallback(async () => {
    const { role } = await readPreviewMember(connection, workspace, userId);
    return ['member', 'admin', 'owner'].includes(role);
  }, [connection, workspace, userId]);
  const membership = useRead(readMember);
  const allowed = !disabled && !!membership.data && !membership.error;
  const [selected, setSelected] = useState<PickedAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [needsReadback, setNeedsReadback] = useState(false);
  const files = useRef<PickedAttachment[]>([]);
  const task = useRef<AbortController | null>(null);
  function replaceFiles(next: PickedAttachment[]) {
    for (const file of files.current) if (!next.includes(file)) discardAttachment(file);
    files.current = next;
    setSelected(next);
  }
  useLayoutEffect(() => {
    setSelected([]); setBusy(false); setNotice(''); setNeedsReadback(false);
    return () => { task.current?.abort(); task.current = null; files.current.forEach(discardAttachment); files.current = []; };
  }, [connection, workspace.id, userId, issueId, allowed]);

  async function chooseOrSend(mode: 'pick' | 'send') {
    if (!allowed || task.current || !connection.uploadAttachment) return;
    const operation = new AbortController();
    const current = () => task.current === operation && !operation.signal.aborted;
    task.current = operation;
    setBusy(true); setNotice(''); setNeedsReadback(false);
    let transmitting: PickedAttachment | undefined;
    let sent = 0;
    try {
      if (mode === 'pick') {
        const picked = await pickAttachments(operation.signal);
        if (!picked.length) return;
        if (!current() || picked.some(file => file.size > attachmentSizeLimit) || files.current.length + picked.length > 16) {
          picked.forEach(discardAttachment);
          if (current()) setNotice('每次最多选择 16 个文件，单个文件不能超过 100 MiB。');
          return;
        }
        replaceFiles([...files.current, ...picked]);
        return;
      }
      for (const file of files.current) {
        await verify();
        if (!await readMember()) throw new AuthError('forbidden');
        if (!current()) return;
        transmitting = file;
        await connection.uploadAttachment(workspace, { kind: 'issue', id: issueId }, file, operation.signal);
        if (!current()) return;
        replaceFiles(files.current.filter(value => value !== file));
        transmitting = undefined;
        sent++;
      }
      setNotice(sent === 1 ? '附件已发送。' : '已发送 ' + sent + ' 个附件。');
    } catch (failure) {
      if (!current()) return;
      if (failure instanceof AuthError && ['forbidden', 'missing', 'signedOut'].includes(failure.kind)) {
        replaceFiles([]);
        setNotice('当前账号无权发送附件。'); void membership.refresh();
      } else if (transmitting) {
        replaceFiles(files.current.filter(value => value !== transmitting));
        setNeedsReadback(true);
        setNotice((sent ? '已发送 ' + sent + ' 个附件。' : '') + transmitting.name + ' 的发送结果待核对。剩余文件仍可发送。');
      } else {
        setNotice(mode === 'pick' ? failure instanceof AuthError && failure.kind === 'request' ? '文件数量或大小超出可用额度。' :
          '无法读取所选文件，请检查文件或可用空间。' : '无法核对议题，恢复连接后请重试。');
      }
    } finally {
      if (current() && (sent || transmitting)) void refresh().catch(() => {});
      if (task.current === operation) { task.current = null; setBusy(false); }
    }
  }

  if (!allowed) return null;
  return <View style={styles.field}>
    {selected.map(file => <View key={file.id} style={styles.rowMeta}>
      <Text style={styles.body}>发送到 {identifier} · {file.name}（{fileSizeLabel(file.size)}）</Text>
      {selected.length > 1 && <Button secondary title="移除" accessibilityLabel={'移除 ' + file.name} disabled={busy}
        onPress={() => replaceFiles(files.current.filter(value => value !== file))} />}
    </View>)}
    <View style={styles.actions}>
      {!!selected.length && <>
        <Button title={busy ? '正在发送附件…' : '确认发送附件'} disabled={busy} onPress={() => void chooseOrSend('send')} />
        <Button title="取消选择" secondary disabled={busy} onPress={() => replaceFiles([])} />
      </>}
      {selected.length < 16 && <Button title={selected.length ? '继续选择附件' : '选择附件'} secondary disabled={busy} onPress={() => void chooseOrSend('pick')} />}
    </View>
    {!!notice && <Text style={styles.body} accessibilityLiveRegion="polite">{notice}</Text>}
    {needsReadback && <Button title="刷新附件列表" secondary onPress={() => void refresh().catch(() => {})} />}
  </View>;
}
