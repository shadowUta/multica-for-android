import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { attachmentSizeLimit, AuthError, type PickedAttachment } from './auth';
import { discardAttachment, pickAttachment } from './attachmentSelection';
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
  const [selected, setSelected] = useState<PickedAttachment>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [needsReadback, setNeedsReadback] = useState(false);
  const file = useRef<PickedAttachment | undefined>(undefined);
  const task = useRef<AbortController | null>(null);
  function clearFile() {
    if (file.current) discardAttachment(file.current);
    file.current = undefined;
  }
  useLayoutEffect(() => {
    setSelected(undefined); setBusy(false); setNotice(''); setNeedsReadback(false);
    return () => { task.current?.abort(); task.current = null; clearFile(); };
  }, [connection, workspace.id, userId, issueId, allowed]);

  async function chooseOrSend(mode: 'pick' | 'send') {
    if (!allowed || task.current || !connection.uploadAttachment) return;
    const operation = new AbortController();
    const current = () => task.current === operation && !operation.signal.aborted;
    task.current = operation;
    setBusy(true); setNotice(''); setNeedsReadback(false);
    let transmitting = false;
    try {
      if (mode === 'pick') {
        const picked = await pickAttachment(operation.signal);
        if (!picked) return;
        if (!current() || picked.size > attachmentSizeLimit) {
          discardAttachment(picked);
          if (current()) setNotice('此文件超过 100 MiB。');
          return;
        }
        clearFile(); file.current = picked; setSelected(picked);
        return;
      }
      const picked = file.current;
      if (!picked) return;
      await verify();
      if (!await readMember()) throw new AuthError('forbidden');
      if (!current()) return;
      transmitting = true;
      await connection.uploadAttachment(workspace, { kind: 'issue', id: issueId }, picked, operation.signal);
      if (current()) {
        clearFile(); setSelected(undefined); setNotice('附件已发送。');
        void refresh().catch(() => {});
      }
    } catch (failure) {
      if (!current()) return;
      if (failure instanceof AuthError && ['forbidden', 'missing', 'signedOut'].includes(failure.kind)) {
        clearFile(); setSelected(undefined);
        setNotice('当前账号无权发送附件。'); void membership.refresh();
      } else if (transmitting) {
        clearFile(); setSelected(undefined);
        setNeedsReadback(true);
        setNotice('暂时无法确认发送结果。请刷新附件列表，核对后再选择文件。');
        void refresh().catch(() => {});
      } else {
        setNotice(mode === 'pick' ? failure instanceof AuthError && failure.kind === 'request' ? '此文件超过 100 MiB。' :
          '无法读取所选文件，请检查文件或可用空间。' : '无法核对议题，恢复连接后请重试。');
      }
    } finally {
      if (task.current === operation) { task.current = null; setBusy(false); }
    }
  }

  if (!allowed) return null;
  return <View style={styles.field}>
    {selected && <Text style={styles.body}>发送到 {identifier} · {selected.name}（{fileSizeLabel(selected.size)}）</Text>}
    <View style={styles.actions}>
      {selected ? <>
        <Button title={busy ? '正在发送附件…' : '确认发送附件'} disabled={busy} onPress={() => void chooseOrSend('send')} />
        <Button title="取消选择" secondary disabled={busy} onPress={() => { clearFile(); setSelected(undefined); }} />
      </> : <Button title="选择附件" secondary disabled={busy} onPress={() => void chooseOrSend('pick')} />}
    </View>
    {!!notice && <Text style={styles.body} accessibilityLiveRegion="polite">{notice}</Text>}
    {needsReadback && <Button title="刷新附件列表" secondary onPress={() => void refresh().catch(() => {})} />}
  </View>;
}
