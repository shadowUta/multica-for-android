import { useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, AppState, Modal, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import type { IssuePreviewScope } from './IssuePreview';
import { listIssueStatuses, type IssueStatus } from './issues';
import { restoreScreenReaderFocus } from './sidebarFocus';
import {
  confirmLocalStatus, previewLocalStatus, readPendingStatus, recoverLocalStatus,
  type StatusDelivery, type StatusPreview,
} from './statusDelivery';
import { useRead } from './useRead';
import { readPreviewMember } from './workflowPreviews';

function mayChange(role: string) {
  return role === 'owner' || role === 'admin' || role === 'member';
}

function failureText(error: unknown) {
  if (error instanceof AuthError) {
    switch (error.kind) {
      case 'conflict': return '议题或工作流已变化，或预览已过期。请重新查看预览。';
      case 'forbidden': return '当前账号没有更改议题状态的权限。';
      case 'missing': return '议题或原操作暂不可用，请重新核对。';
      case 'storage': return '无法读取或保存本机状态变更记录。';
      case 'network': return '无法连接服务。恢复网络后请重新核对。';
      case 'server':
      case 'rateLimit': return '服务暂时无法处理请求，请稍后重试。';
    }
  }
  return '无法核对服务返回的状态变更记录。';
}

type Props = {
  scope: IssuePreviewScope; delivery: StatusDelivery; onStatusChanged?: () => void;
  onClose: () => void; openerRef: RefObject<View | null>; unavailable?: boolean;
};

export function LocalStatusPreview({ scope, delivery, onClose, openerRef, unavailable, onStatusChanged }: Props) {
  const { styles } = useContext(ThemeContext);
  const closeRef = useRef<View>(null);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  useLayoutEffect(() => {
    const listener = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => listener.remove();
  }, []);
  const read = useCallback(async () => {
    const { role } = await readPreviewMember(delivery.connection, delivery.workspace, delivery.userId);
    if (!mayChange(role)) throw new AuthError('forbidden');
    return listIssueStatuses(delivery.connection, delivery.workspace);
  }, [delivery]);
  const visible = foreground && !unavailable && delivery.issueId === scope.issue.id &&
    delivery.workspace.id === scope.workspace.id && delivery.userId === scope.userId && delivery.connection === scope.connection;
  const access = useRead(read, 30_000, scope.invalidation, undefined, visible);
  function close() {
    const opener = openerRef.current;
    onClose();
    if (opener?.isConnected) restoreScreenReaderFocus(opener);
  }
  return <Modal visible animationType="none" onRequestClose={close} onShow={() => {
    if (closeRef.current) AccessibilityInfo.sendAccessibilityEvent(closeRef.current, 'focus');
  }}>
    <SafeAreaView style={styles.root} accessibilityViewIsModal>
      <ScrollView contentContainerStyle={[styles.paneContent, styles.widePane]}>
        <View style={styles.actions}><Button title="关闭预览" secondary ref={closeRef} onPress={close} /></View>
        <Text accessibilityRole="header" style={styles.name}>更改议题状态</Text>
        {access.error && <ReadStatus {...access} label="状态变更权限" onRefresh={() => void access.refresh()} />}
        {access.loading && !access.data && <Text style={styles.body}>正在核对状态变更权限…</Text>}
        {visible && !access.error && access.data && <StatusForm scope={scope} delivery={delivery} statuses={access.data}
          onStatusChanged={onStatusChanged} onAccessDenied={access.revoke} />}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}

function StatusForm({ scope, delivery, statuses, onStatusChanged, onAccessDenied }: Pick<Props, 'scope' | 'delivery' | 'onStatusChanged'> & {
  statuses: IssueStatus[]; onAccessDenied: (reason: 'forbidden' | 'missing') => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const { issue, refreshIssue, statusLabel } = scope;
  const [target, setTarget] = useState('');
  const [plan, setPlan] = useState<StatusPreview>();
  // Undefined means the journal has not yet been read successfully.
  const [pending, setPending] = useState<StatusPreview | null>();
  const [notice, setNotice] = useState<{ kind: 'success' | 'pending' | 'error'; text: string }>();
  const [busy, setBusy] = useState(false);
  const request = useRef<object | null>(null);
  const changed = useRef(onStatusChanged);
  useLayoutEffect(() => { changed.current = onStatusChanged; }, [onStatusChanged]);
  const choices = statuses.filter(status => status.key !== issue.status);
  const available = choices.some(choice => choice.key === target);
  const currentPlan = plan && plan.revision === issue.revision && plan.from === issue.status &&
    plan.target === target && available ? plan : undefined;
  const label = (key: string) => statusLabel(key, statuses.find(status => status.key === key)?.name);
  const agent = (id: string) => scope.agents?.find(item => item.id === id)?.name || id;

  async function verifyIssue(current: () => boolean, expected?: { from: string; revision: number }) {
    if (!current()) throw new AuthError('sessionChange');
    const snapshot = await refreshIssue();
    if (!current()) throw new AuthError('sessionChange');
    if (snapshot.id !== delivery.issueId || snapshot.projectId !== issue.projectId) throw new AuthError('missing');
    if (expected && (snapshot.revision !== expected.revision || snapshot.status !== expected.from)) throw new AuthError('conflict');
  }

  async function run(work: (current: () => boolean) => Promise<void>) {
    if (request.current || AppState.currentState !== 'active') return;
    const ticket = {};
    const current = () => request.current === ticket && AppState.currentState === 'active';
    request.current = ticket;
    setBusy(true);
    setNotice(undefined);
    try {
      await work(current);
    } catch (error) {
      if (!current()) return;
      setPlan(undefined);
      if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        setPending(undefined);
        onAccessDenied(error.kind);
        return;
      }
      setNotice({ kind: 'error', text: failureText(error) });
      try {
        const record = await readPendingStatus(delivery);
        if (current()) setPending(record);
      } catch {
        if (current()) setPending(undefined);
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  function apply(outcome: Awaited<ReturnType<typeof recoverLocalStatus>>) {
    setPlan(undefined);
    setPending(outcome.kind === 'pending' ? outcome.preview : null);
    if (outcome.kind === 'sent') {
      setNotice({ kind: 'success', text: '服务已确认状态变更。' });
      setTarget('');
      changed.current?.();
      void refreshIssue().catch(() => {});
    }
    if (outcome.kind === 'pending') setNotice({ kind: 'pending', text: '状态变更结果待核对。请按原操作查询回执。' });
  }

  function checkJournal() {
    return run(async current => {
      const record = await readPendingStatus(delivery);
      if (!current()) return;
      setPending(record);
      if (!record) return;
      await verifyIssue(current);
      const outcome = await recoverLocalStatus(delivery, current);
      if (current()) apply(outcome);
    });
  }

  useLayoutEffect(() => {
    void checkJournal();
    return () => { request.current = null; };
  }, [delivery]);

  function preview() {
    const revision = issue.revision;
    if (!available || revision === undefined || pending !== null) return;
    setPlan(undefined);
    void run(async current => {
      const expected = { from: issue.status, revision };
      await verifyIssue(current, expected);
      const result = await previewLocalStatus(delivery, issue, target);
      await verifyIssue(current, expected);
      setPlan(result);
    });
  }

  function confirm() {
    if (!currentPlan || pending !== null) return;
    void run(async current => {
      await verifyIssue(current, currentPlan);
      const result = await confirmLocalStatus(delivery, currentPlan, current);
      if (current()) apply(result);
    });
  }

  const displayed = pending || currentPlan;
  return <View style={styles.form}>
    <Text style={styles.label}>当前状态 {label(issue.status)}</Text>
    {pending === null && <>
      {issue.revision === undefined && <Text style={styles.notice}>服务未提供议题修订号，无法核对预览。</Text>}
      {choices.length === 0 && <Text style={styles.body}>暂无可选的其他状态。</Text>}
      <View style={styles.actions}>{choices.map(choice => <Button secondary key={choice.key} disabled={busy}
        title={(target === choice.key ? '已选 · ' : '') + label(choice.key)}
        onPress={() => { setTarget(choice.key); setPlan(undefined); setNotice(undefined); }} />)}</View>
      <Button title="查看预览" disabled={busy || !available || issue.revision === undefined} onPress={preview} />
    </>}
    {displayed && <View accessibilityLiveRegion="polite" style={styles.detailSection}>
      <Text style={styles.label}>状态变更 {label(displayed.from)} → {label(displayed.target)}</Text>
      <Text style={styles.body}>议题修订 {displayed.revision} · 工作流版本 {displayed.workflowVersion}</Text>
      <Text style={styles.body}>变更后负责人 {displayed.handler ? agent(displayed.handler) : '未指派'}</Text>
      <Text style={styles.body}>{displayed.queue.length ? '预计排队运行 ' + displayed.queue.map(agent).join('、') : '预计不会排队运行。'}</Text>
      {currentPlan && !pending && <Button title="确认更改状态" disabled={busy} onPress={confirm} />}
    </View>}
    {plan && !currentPlan && !pending && <Text style={styles.notice}>议题已更新，请重新查看预览。</Text>}
    {notice && <Text accessibilityLiveRegion="polite" style={notice.kind === 'error' ? styles.notice :
      [styles.body, notice.kind === 'success' ? styles.positiveStatus : {
        color: colors.text, borderColor: colors.border, borderWidth: 1, borderRadius: 8, padding: 10,
      }]}>{notice.text}</Text>}
    {pending && <Button title="核对状态变更回执" secondary disabled={busy} onPress={() => void checkJournal()} />}
    {pending === undefined && <Button title={busy ? '正在读取状态变更记录…' : '重新读取状态变更记录'}
      secondary disabled={busy} onPress={() => void checkJournal()} />}
  </View>;
}
