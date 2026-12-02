import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { AuthError, object } from './auth';
import { Field } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import { listWorkspaces, pathId, type Workspace, type WorkspaceConnection } from './workspaces';
import { writeErrorMessage } from './WorkspaceWrite';

type Props = {
  connection: WorkspaceConnection; origin: string; userId: string; storageFor: (key: string) => SessionStorage;
  onCreated: (workspace: Workspace) => void; onCancel: () => void; onBusy?: (busy: boolean) => void;
};
const defaults = { name: '', slug: '', pending: '' };

export function WorkspaceCreateScreen({ connection, origin, userId, storageFor, onCreated, onCancel, onBusy }: Props) {
  const { styles } = useContext(ThemeContext);
  const form = useWorkspaceForm({ origin, userId, storageFor, workspace: { id: '' } }, 'workspace.create', defaults);
  const readConfig = useCallback(async () => {
    try { return object(await connection.request('/api/config')).workspace_creation_disabled !== true; }
    catch (error) { if (error instanceof AuthError && error.kind === 'missing') return true; throw error; }
  }, [connection]);
  const policy = useRead(readConfig, 60_000, 0);
  const name = form.value.name.trim();
  const slug = form.value.slug.trim().toLowerCase();
  const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
  const pending = form.value.pending === 'yes';
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const running = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function submit() {
    if (running.current || !form.ready || !validSlug || !name || (!pending && (!policy.data || policy.error))) return;
    running.current = true;
    setBusy(true);
    onBusy?.(true);
    setNotice('');
    try {
      let expectedId: string | undefined;
      if (!pending) {
        // The slug is unique on the server. Remember it before sending, so re-opening after a lost
        // response reconciles this submission from the workspace directory.
        form.change({ pending: 'yes' });
        await form.flush();
        if (!live.current) return;
        try {
          const saved = object(await connection.request('/api/workspaces', 'POST', undefined, { name, slug }));
          if (saved.slug !== slug || saved.name !== name) throw new AuthError('protocol');
          expectedId = pathId(saved.id);
        } catch (error) {
          if (error instanceof AuthError && ['conflict','request','forbidden','rateLimit','missing','signedOut'].includes(error.kind)) {
            if (live.current) { form.change({ pending: '' }); await form.flush(); }
            throw error;
          }
        }
      }
      const available = await listWorkspaces(connection);
      if (!live.current) return;
      const found = available.find(item => item.slug === slug && item.name === name && (!expectedId || item.id === expectedId));
      if (!found) {
        setNotice('工作区列表中暂未找到本次创建的工作区。可再次核对，或修改后使用同一地址重试。');
        return;
      }
      await form.clear(await form.flush());
      if (live.current) onCreated(found);
    } catch (error) {
      if (live.current) setNotice(error instanceof AuthError && error.kind === 'conflict'
        ? '这个工作区地址已被使用，请更换地址。' : writeErrorMessage(error));
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
      onBusy?.(false);
    }
  }
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.paneContent, styles.widePane, styles.form]}>
    {(policy.loading || policy.error) && <ReadStatus {...policy} label="工作区创建设置" onRefresh={() => void policy.refresh()} />}
    {policy.data === false && <Text style={styles.notice}>此服务已关闭工作区创建。</Text>}
    <Field label="工作区名称" value={form.value.name} set={value => form.change({ name: value })} editable={form.ready && !busy && !pending} />
    <Field label="工作区地址标识" value={form.value.slug} set={value => form.change({ slug: value })} editable={form.ready && !busy && !pending} />
    <Text style={styles.rowCaption}>使用小写英文字母、数字，可用短横线分隔，例如 design-team。</Text>
    {!!notice && <Text style={styles.body} accessibilityLiveRegion="polite">{notice}</Text>}
    {!!form.error && <Button secondary title={form.error + ' 重试'} onPress={form.retry} />}
    <Button title={pending ? '核对创建结果' : '创建工作区'} disabled={!form.ready || !!form.error || busy || !name || !validSlug || (!pending && (!policy.data || !!policy.error))} onPress={() => void submit()} />
    {pending && <Button secondary title="返回修改" disabled={busy} onPress={() => { form.change({ pending: '' }); setNotice(''); }} />}
    <Button title="返回工作区管理" secondary disabled={busy} onPress={onCancel} />
  </ScrollView>;
}
