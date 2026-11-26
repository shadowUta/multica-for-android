import { useCallback, useContext, useRef, useState } from 'react';
import { AppState, Keyboard, Text, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, ReadStatus, ThemeContext } from './controls';
import {
  closeDispatchAttempt, dispatchIssue, DispatchError, dispatchRecovery, matchingRun, readIntent, unassigned,
  type DispatchTarget, type Intent,
} from './dispatch';
import { issuePageSize, listIssues, loadIssueRuns, loadRunMessages, type Run } from './issues';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import { runtimeStatus, type Devices, type Workspace, type WorkspaceConnection } from './workspaces';

const statusNames: Record<string, string> = {
  backlog: '待排期', todo: '待办', in_progress: '进行中', in_review: '待审核',
  blocked: '阻塞', done: '已完成', cancelled: '已取消', triage: '待分流',
  queued: '已排队', dispatched: '设备已领取', running: '运行中', completed: '成功',
  failed: '失败', deferred: '已暂缓', waiting_local_directory: '等待本地目录',
  waiting_capacity: '等待执行容量', pending: '等待调度',
};

function statusName(status: string) {
  return Object.hasOwn(statusNames, status) ? statusNames[status] : status;
}

export function IssueList({ workspace, connection, onOpen, invalidation, query, page, onSearch, onPage }: {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; onOpen: (id: string) => void;
  query: string; page: number; onSearch: (query: string) => void; onPage: (page: number) => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const [draft, setDraft] = useState(query);
  const read = useCallback(() => listIssues(connection, workspace, query, page), [connection, workspace, query, page]);
  const snapshot = useRead(read, 20_000, invalidation);
  function search() {
    Keyboard.dismiss();
    onSearch(draft.trim());
  }
  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.name}>{workspace.name} · 议题</Text>
      <TextInput accessibilityLabel="搜索议题" placeholder="搜索编号或标题" placeholderTextColor={colors.muted}
        style={styles.input} value={draft} onChangeText={setDraft} onSubmitEditing={search}
        maxLength={120} returnKeyType="search" autoCorrect={false} />
      <Button title="搜索" secondary onPress={search} />
      <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
      {snapshot.data?.issues.map((issue) => <Button key={issue.id} secondary
        title={`${issue.identifier} · ${issue.title} · ${statusName(issue.status)}`}
        onPress={() => onOpen(issue.id)} disabled={!!snapshot.error} />)}
      {snapshot.data?.issues.length === 0 && <Text style={styles.body}>这一页没有匹配的议题。</Text>}
      {!!snapshot.data && (page > 0 || snapshot.data.total > issuePageSize) && (
        <View style={styles.actions}>
          <Button title="上一页" secondary disabled={page === 0 || snapshot.loading} onPress={() => onPage(page - 1)} />
          <Button title="下一页" secondary disabled={snapshot.loading || (page + 1) * issuePageSize >= snapshot.data.total}
            onPress={() => onPage(page + 1)} />
        </View>
      )}
    </View>
  );
}

const outcomeNames: Record<Intent['outcome'], string> = {
  unconfirmed: '派发结果待核对', queued: '服务端报告已排队', coalesced: '服务端已合并至已有运行',
  deferred: '服务端暂缓运行', blocked: '议题已指派，服务端未启动运行', rejected: '服务端拒绝了本次提交',
  closed: '已结束旧尝试',
};

function rejectionNotice(reason: string) {
  switch (reason) {
    case 'agent_archived': return '该智能体已归档，请选择其他智能体。';
    case 'agent_missing': return '该智能体已不在当前工作区，请刷新后重新选择。';
    case 'agent_forbidden': return '当前账号无权向该智能体派发。请选择获授权的目标。';
    case 'project_access_blocked': return '该智能体的所有者无权访问此私有项目，请选择其他目标。';
    case 'issue_revision_conflict': return '提交时议题已更新，请核对当前版本后重新确认。';
    case 'issue_missing': return '议题已移除或当前账号无法访问，请返回议题列表。';
    case 'authentication_required': return '会话已失效，请重新登录后再派发。';
    default: return '请刷新议题和设备状态，再选择要派发的目标。';
  }
}

function dispatchNotice(error: unknown) {
  if (error instanceof DispatchError) {
    return {
      busy: '此议题正在提交，请稍候。',
      offline: '请保持应用在前台，并确认目标设备在线后重试。',
      binding: '设备、智能体绑定或调用权限已变化，请刷新后重新选择。',
      issueChanged: '议题已更新、已指派或有活动运行，请核对刷新后的状态。',
      preflight: '服务端未确认会启动运行。请检查议题状态、阻塞项与调用权限。',
      unresolved: '上一次提交仍待核对。请先核对指派与运行记录。',
    }[error.kind];
  }
  if (error instanceof AuthError) {
    if (error.kind === 'forbidden' || error.kind === 'missing') return '当前账号无权执行该操作，或资源已移除。';
    if (error.kind === 'storage') return '无法读取或保存本机派发记录，请重试刷新。';
    if (error.kind === 'conflict') return '提交时议题已变化，请核对刷新后的状态。';
    if (error.kind === 'network') return '无法连接服务，请重新联网后刷新。';
    if (error.kind === 'rateLimit') return '请求过于频繁，请稍后再试。';
  }
  return '无法完成派发检查，请刷新并确认服务版本。';
}

function RunMessages({ connection, workspace, issueId, runId, invalidation }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; runId: string; invalidation: number;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => loadRunMessages(connection, workspace, issueId, runId),
    [connection, workspace, issueId, runId]);
  const messages = useRead(read, 12_000, invalidation);
  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.name}>运行输出</Text>
      {messages.error && <Text accessibilityRole="alert" style={styles.notice}>
        {messages.error === 'missing' || messages.error === 'forbidden'
          ? '当前账号无法查看这次运行的输出。' : '暂时无法更新运行输出。'}
      </Text>}
      {messages.data?.length === 0 && <Text style={styles.body}>暂无文本输出。</Text>}
      {messages.data?.map(([seq, content]) => (
        <Text key={seq} selectable style={styles.label}>{content}</Text>
      ))}
    </View>
  );
}

function RunDetails({ run, intent, devices, connection, workspace, issueId, invalidation }: {
  run: Run; intent?: Intent; devices?: Devices; connection: WorkspaceConnection;
  workspace: Workspace; issueId: string; invalidation: number;
}) {
  const { styles } = useContext(ThemeContext);
  const reportedRuntime = devices?.runtimes.find((item) => item.id === run.runtimeId);
  return (
    <View style={styles.form}>
      <View style={styles.account}>
        <Text accessibilityRole="header" style={styles.name}>{statusName(run.status)}</Text>
        <Text selectable style={styles.body}>Run ID {run.id}</Text>
        {!!run.agentId && <Text selectable style={styles.body}>智能体 ID {run.agentId}</Text>}
        {!!intent && <Text selectable style={styles.body}>提交时所选 Runtime {intent.runtimeId}</Text>}
        <Text selectable style={styles.label}>
          {run.runtimeId
            ? `${run.startedAt ? '服务端记录的执行 Runtime' : '当前运行记录中的 Runtime'}\n${reportedRuntime ? reportedRuntime.name + '\n' : ''}${run.runtimeId}`
            : '执行设备未知'}
        </Text>
        {!!run.runtimeId && !run.startedAt && <Text style={styles.body}>该记录尚无开始执行时间。</Text>}
        {!!intent && !!run.runtimeId && run.runtimeId !== intent.runtimeId && (
          <Text accessibilityRole="alert" style={styles.notice}>运行记录中的 Runtime 与提交时选择的设备不同。</Text>
        )}
        {!!run.startedAt && <Text style={styles.body}>开始 {run.startedAt}</Text>}
        {!!run.completedAt && <Text style={styles.body}>结束 {run.completedAt}</Text>}
        {!!run.retryOf && <Text selectable style={styles.body}>服务端重试自 {run.retryOf}</Text>}
        {!!run.reason && <Text selectable style={styles.label}>失败原因 {run.reason}</Text>}
        {!!run.error && <Text selectable style={styles.notice}>{run.error}</Text>}
        {!!run.result && <Text selectable style={styles.label}>{run.result}</Text>}
      </View>
      <RunMessages connection={connection} workspace={workspace} issueId={issueId} runId={run.id}
        invalidation={invalidation} />
    </View>
  );
}

export function IssueScreen({
  workspace, connection, userId, issueId, runId, onRun, invalidation, dispatchStorage, storageKey,
  devices, devicesFresh, setDispatching, onInvalidate,
}: {
  workspace: Workspace; connection: WorkspaceConnection; userId: string; issueId: string;
  runId: string; onRun: (id: string) => void; invalidation: number; dispatchStorage: SessionStorage;
  storageKey: string; devices?: Devices; devicesFresh: boolean;
  setDispatching: (value: boolean) => void; onInvalidate: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [runtimeId, setRuntimeId] = useState('');
  const [target, setTarget] = useState<DispatchTarget>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const read = useCallback(async () => {
    const detail = await loadIssueRuns(connection, workspace, issueId);
    // A journal error blocks mutation while the server's issue and run history remain readable.
    try {
      return { ...detail, intent: await readIntent(dispatchStorage), storageFailed: false };
    } catch {
      return { ...detail, intent: undefined, storageFailed: true };
    }
  }, [connection, workspace, issueId, dispatchStorage]);
  const snapshot = useRead(read, 12_000, invalidation);
  const detail = snapshot.data;
  const issue = detail?.issue;
  const intent = detail?.intent;
  const run = detail?.runs.find((item) => item.id === runId);
  const runtime = devices?.runtimes.find((item) => item.id === runtimeId);
  const candidate = issue && intent ? matchingRun(intent, issue, detail.runs, userId) : undefined;
  const recovery = detail && intent ? dispatchRecovery(intent, detail) : undefined;
  const retry = recovery === 'retry';
  const canClose = recovery === 'finish' && !snapshot.error;
  const selectedTarget = target && devices?.agents.find((agent) => agent.id === target.agentId);
  const targetStillValid = !!runtime?.selectable && runtime.status === 'online' &&
    !!selectedTarget?.callable && selectedTarget.runtimeId === target?.runtimeId && runtime.id === target?.runtimeId;
  const canDispatch = !!detail && !!issue && unassigned(issue) && detail.active.length === 0 &&
    (!intent || intent.outcome === 'rejected' || retry || recovery === 'resume') &&
    !detail.storageFailed && !snapshot.error && devicesFresh;

  async function runAction(action: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setDispatching(true);
    setBusy(true);
    setNotice('');
    try {
      await action();
    } catch (error) {
      setNotice(dispatchNotice(error));
    } finally {
      setTarget(undefined);
      // Keep actions disabled until a read-back has replaced the old issue and journal view.
      await snapshot.refresh();
      onInvalidate();
      submitting.current = false;
      setBusy(false);
      setDispatching(false);
    }
  }

  function confirm() {
    if (!target || !issue || !canDispatch || !targetStillValid || snapshot.loading) return;
    void runAction(async () => {
      const receipt = await dispatchIssue({
        connection, workspace, userId, issue, target, key: storageKey, storage: dispatchStorage, retry,
        foreground: () => AppState.currentState === 'active',
      });
      if (receipt.outcome === 'rejected') {
        setRuntimeId('');
        setNotice(rejectionNotice(receipt.reason));
      }
    });
  }

  function closeAttempt() {
    if (!issue || !intent || !canClose || snapshot.loading) return;
    void runAction(async () => {
      await closeDispatchAttempt({
        connection, workspace, issue, key: storageKey, storage: dispatchStorage, expected: intent,
        foreground: () => AppState.currentState === 'active',
      });
      setRuntimeId('');
    });
  }

  return (
    <View style={styles.form}>
      {issue && <View style={styles.heading}>
        <Text accessibilityRole="header" style={styles.name}>{issue.identifier} · {issue.title}</Text>
        <Text style={styles.body}>议题状态 {statusName(issue.status)}</Text>
        {!!issue.assigneeId && <Text selectable style={styles.body}>
          当前指派 {devices?.agents.find((agent) => agent.id === issue.assigneeId)?.name || issue.assigneeId}
        </Text>}
      </View>}
      <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
      {runId ? run ? (
        <RunDetails key={run.id} run={run} intent={candidate?.id === run.id ? intent : undefined}
          devices={devices} connection={connection} workspace={workspace} issueId={issueId} invalidation={invalidation} />
      ) : detail && <Text style={styles.body}>当前记录中找不到这次运行。</Text> : (
        <>
          {notice !== '' && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
          {detail?.storageFailed && <Text accessibilityRole="alert" style={styles.notice}>
            无法读取本机派发记录。刷新后才能继续派发。
          </Text>}
          {intent && <View style={styles.account}>
            <Text style={styles.label}>{outcomeNames[intent.outcome]}</Text>
            <Text selectable style={styles.body}>提交时所选 Runtime {intent.runtimeId}</Text>
            {intent.outcome === 'rejected' || intent.outcome === 'closed' ?
              (!notice && (intent.outcome === 'rejected' || intent.reason !== '') &&
                <Text style={styles.body}>{rejectionNotice(intent.reason)}</Text>) :
              intent.reason !== '' && <Text selectable style={styles.body}>服务端原因 {intent.reason}</Text>}
            {intent.outcome !== 'rejected' && intent.outcome !== 'closed' && devicesFresh &&
              (!devices?.runtimes.some((item) => item.id === intent.runtimeId && item.selectable) ||
              !devices.agents.some((agent) => agent.callable && agent.id === intent.agentId &&
              agent.runtimeId === intent.runtimeId)) && <Text accessibilityRole="alert" style={styles.notice}>
              当前绑定或可用权限已变更，请核对运行记录中的 Runtime。
            </Text>}
            {candidate ? <Button secondary title="查看可能关联的运行" onPress={() => onRun(candidate.id)} /> :
              (intent.outcome === 'queued' || intent.outcome === 'unconfirmed' || intent.outcome === 'coalesced') &&
                <Text style={styles.body}>目前无法唯一关联到本次提交的 run，请查看议题运行历史。</Text>}
            {retry && <Text style={styles.body}>
              已回读原议题版本，暂未看到指派或新增运行。再次提交需要重新确认。
            </Text>}
            {canClose && <>
              <Text style={styles.body}>
                议题版本已更新，回读仍未发现指派、活动任务或新增运行。请先核对电脑端记录。结束旧尝试只更新本机记录，之后可按当前版本重新确认。
              </Text>
              <Button title="已核对，结束旧尝试" secondary disabled={busy || snapshot.loading} onPress={closeAttempt} />
            </>}
            {intent.outcome === 'closed' && !recovery &&
              <Text style={styles.body}>当前指派、议题版本或运行记录有变化，请核对后再派发。</Text>}
          </View>}
          {canDispatch && <View style={styles.form}>
            <Text accessibilityRole="header" style={styles.name}>派发到设备</Text>
            {devices?.runtimes.filter((item) => item.selectable && (!retry || item.id === intent?.runtimeId))
              .map((item) => <Button key={item.id} title={`${item.name} · ${runtimeStatus(item)}`}
                secondary={item.id !== runtimeId} disabled={busy || item.status !== 'online'}
                onPress={() => { setRuntimeId(item.id); setTarget(undefined); }} />)}
            {!devices?.runtimes.some((item) => item.selectable) && <Text style={styles.body}>暂无获授权的设备。</Text>}
            {runtime && devices?.agents.filter((agent) => agent.callable && agent.runtimeId === runtimeId &&
              (!retry || agent.id === intent?.agentId)).map((agent) => (
                <Button key={agent.id} title={agent.name} secondary={target?.agentId !== agent.id}
                  disabled={busy || runtime.status !== 'online'}
                  onPress={() => setTarget({ agentId: agent.id, runtimeId })} />
              ))}
            {runtime && !devices?.agents.some((agent) => agent.callable && agent.runtimeId === runtimeId &&
              (!retry || agent.id === intent?.agentId)) && <Text style={styles.body}>此设备暂无可调用的绑定智能体。</Text>}
          </View>}
          {target && issue && <View style={styles.account}>
            <Text accessibilityRole="header" style={styles.name}>确认派发</Text>
            <Text style={styles.label}>{workspace.name} · {issue.identifier} · {issue.title}</Text>
            <Text style={styles.label}>{selectedTarget?.name || target.agentId} → {runtime?.name || target.runtimeId}</Text>
            <Text selectable style={styles.body}>Runtime ID {target.runtimeId}</Text>
            <Text style={styles.body}>服务端按智能体绑定安排运行。派发期间改绑可能迁移排队任务。</Text>
            <Button title={busy ? '正在提交并核对…' : retry ? '确认重新派发' : '确认并派发'}
              disabled={busy || !canDispatch || !targetStillValid || snapshot.loading} onPress={confirm} />
            <Button title="返回选择" secondary disabled={busy} onPress={() => setTarget(undefined)} />
          </View>}
          {detail && <View style={styles.form}>
            <Text accessibilityRole="header" style={styles.name}>运行历史</Text>
            {detail.runs.length === 0 && <Text style={styles.body}>暂无运行记录。</Text>}
            {detail.runs.map((item) => <Button key={item.id} secondary disabled={busy || !!snapshot.error}
              title={`${statusName(item.status)} · ${item.id}`} onPress={() => onRun(item.id)} />)}
          </View>}
        </>
      )}
    </View>
  );
}
