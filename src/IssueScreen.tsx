import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, Keyboard, Pressable, TextInput, type HostInstance, View } from 'react-native';
import { AuthError } from './auth';
import { IssueResources } from './IssueResources';
import { Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import {
  closeDispatchAttempt, dispatchAttempts, dispatchIssue, DispatchError, dispatchRecovery, matchingRun, readIntent, unassigned,
  type DispatchTarget, type Intent,
} from './dispatch';
import {
  getIssue, issuePageSize, listIssues, listIssueStatuses, readIssueRuns, loadRunMessages,
  type Issue, type IssueStatus, type Run,
} from './issues';
import { IssueComments } from './IssueComments';
import { RunOutputParagraphContext } from './IssueDetailScroll';
import { IssuePreview } from './IssuePreview';
import type { SessionStorage } from './session';
import { isAccessError, isRetryableReadError, useRead } from './useRead';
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

const builtInWorkflow = ['triage', 'backlog', 'todo', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'];

function workflowLabel(key: string, label?: string) {
  return builtInWorkflow.includes(key) ? statusName(key) : label || key;
}

type IssueListProps = {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; onOpen: (id: string) => void;
  projectId?: string;
  selectedId: string; navigationLocked: boolean;
  query: string; page: number; status: string;
  onSearch: (query: string) => void; onPage: (page: number) => void; onStatus: (status: string) => void;
};

export function IssueList(props: IssueListProps) {
  const { workspace, connection, invalidation, query, page, status, projectId } = props;
  const read = useCallback(() => listIssueStatuses(connection, workspace), [connection, workspace]);
  const catalog = useRead(read, 60_000, invalidation);
  return <IssueListPage key={JSON.stringify([projectId, query, page, status])} {...props}
    catalog={catalog.data} refreshCatalog={catalog.refresh} />;
}

function IssueListPage({
  workspace, connection, onOpen, invalidation, selectedId, navigationLocked, query, page, status, onSearch, onPage,
  onStatus, catalog, refreshCatalog, projectId,
}: IssueListProps & { catalog?: IssueStatus[]; refreshCatalog: () => void }) {
  const { styles, colors } = useContext(ThemeContext);
  const searchTextStyle = useWorkspaceTextStyle([styles.input, styles.searchInput]);
  const [draft, setDraft] = useState(query);
  const [filterOpen, setFilterOpen] = useState(false);
  const read = useCallback(() => listIssues(connection, workspace, query, page, status, projectId),
    [connection, workspace, query, page, status, projectId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const disabled = navigationLocked || !!snapshot.error;
  const statuses = new Map((catalog ?? builtInWorkflow.map((key) => ({ key, name: statusName(key) })))
    .map(({ key, name }) => [key, workflowLabel(key, name)]));
  const groups = new Map<string, Issue[]>();
  for (const issue of snapshot.data?.issues ?? []) {
    if (!statuses.has(issue.status)) statuses.set(issue.status, workflowLabel(issue.status, issue.statusName));
    const group = groups.get(issue.status);
    if (group) group.push(issue);
    else groups.set(issue.status, [issue]);
  }
  const filterLabel = status ? statuses.get(status) ?? status : '全部状态';
  function search() {
    Keyboard.dismiss();
    onSearch(draft.trim());
  }
  return (
    <View style={styles.form}>
      <View style={styles.searchRow}>
        <TextInput accessibilityLabel="搜索议题" placeholder="搜索编号或标题" placeholderTextColor={colors.muted}
          {...searchTextStyle} value={draft} onChangeText={setDraft} onSubmitEditing={search}
          editable={!navigationLocked} maxLength={120} returnKeyType="search" autoCorrect={false} />
        <Button title="搜索" secondary disabled={navigationLocked} onPress={search} />
      </View>
      <View style={styles.actions}>
        <Button title={`状态 · ${filterLabel}`} secondary disabled={navigationLocked}
          onPress={() => setFilterOpen(!filterOpen)} />
      </View>
      {filterOpen && <View style={styles.rowGroup}>
        {[['', '全部状态'], ...statuses].map(([key, name]) => (
          <Pressable key={key} accessibilityRole="button" accessibilityLabel={name}
            accessibilityState={{ selected: key === status, disabled: navigationLocked }} disabled={navigationLocked}
            onPress={() => { setFilterOpen(false); onStatus(key); }}
            style={({ pressed }) => [styles.listRow, key === status && styles.selectedRow, pressed && styles.pressed]}>
            <Text style={styles.rowTitle}>{name}</Text>
          </Pressable>
        ))}
      </View>}
      <ReadStatus {...snapshot} onRefresh={() => { void snapshot.refresh(); void refreshCatalog(); }} />
      {[...statuses].map(([key, label]) => {
        const issues = groups.get(key);
        if (!issues) return null;
        return <View key={key} style={styles.rowGroup}>
          <Text accessibilityRole="header" style={[
            styles.issueGroupTitle, key === 'done' && styles.positiveStatus, key === 'blocked' && styles.errorStatus,
            (key === 'in_progress' || key === 'in_review') && styles.activeStatus,
          ]}>{label}</Text>
          {issues.map((issue) => (
            <Pressable key={issue.id} accessibilityRole="button"
              accessibilityLabel={`${issue.identifier} · ${issue.title} · ${label}`}
              accessibilityState={{ disabled, selected: issue.id === selectedId }}
              disabled={disabled} onPress={() => onOpen(issue.id)}
              style={({ pressed }) => [
                styles.listRow, issue.id === selectedId && styles.selectedRow, pressed && styles.pressed,
                !!snapshot.error && styles.disabled,
              ]}>
              <Text style={styles.rowTitle}>{issue.title}</Text>
              <Text style={styles.rowCaption}>{issue.identifier}</Text>
            </Pressable>
          ))}
        </View>;
      })}
      {snapshot.data?.issues.length === 0 && <Text style={styles.body}>这一页没有匹配的议题。</Text>}
      {!!snapshot.data && (page > 0 || snapshot.data.total > issuePageSize) && (
        <View style={styles.actions}>
          <Button title="上一页" secondary
            disabled={navigationLocked || page === 0 || snapshot.loading} onPress={() => onPage(page - 1)} />
          <Button title="下一页" secondary
            disabled={navigationLocked || snapshot.loading || (page + 1) * issuePageSize >= snapshot.data.total}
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
      unresolved: '旧请求仍待核对。请按下方恢复步骤检查后刷新。',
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

function RunOutputParagraph({ seq, content }: { seq: number; content: string }) {
  const { styles } = useContext(ThemeContext);
  const setParagraph = useContext(RunOutputParagraphContext);
  const ref = useCallback((node: HostInstance | null) => { setParagraph(seq, node); }, [seq, setParagraph]);
  return <Text ref={ref} selectable style={styles.label}>{content}</Text>;
}

type RunAccess = {
  verifyRun: (id: string, epoch?: number) => Promise<number>;
  allowsRun: (id: string, epoch: number) => boolean | undefined;
  revokeRunAccess: (epoch: number, kind: 'forbidden' | 'missing') => void;
};

function RunMessages({ connection, workspace, issueId, runId, invalidation, verifyRun, allowsRun,
  revokeRunAccess }: RunAccess & {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; runId: string; invalidation: number;
}) {
  const { styles } = useContext(ThemeContext);
  const source = useMemo(() => ({ connection, workspace, issueId, runId, verifyRun, allowsRun, revokeRunAccess }),
    [connection, workspace, issueId, runId, verifyRun, allowsRun, revokeRunAccess]);
  const activeView = useRef<{ source: typeof source }>(undefined);
  const read = useCallback(async () => {
    const { connection, workspace, issueId, runId, verifyRun, allowsRun, revokeRunAccess } = source;
    const view = activeView.current;
    const checkView = () => {
      if (view?.source !== source || activeView.current !== view) throw new AuthError('sessionChange');
    };
    checkView();
    const epoch = await verifyRun(runId);
    checkView();
    if (!allowsRun(runId, epoch)) throw new AuthError('missing');
    let messages: Awaited<ReturnType<typeof loadRunMessages>>;
    try {
      messages = await loadRunMessages(connection, workspace, issueId, runId);
    } catch (error) {
      checkView();
      if (error instanceof AuthError && isAccessError(error.kind)) revokeRunAccess(epoch, error.kind);
      throw error;
    }
    checkView();
    await verifyRun(runId, epoch);
    checkView();
    return { epoch, messages };
  }, [source]);
  useLayoutEffect(() => {
    // A response may only affect the view and read source that started it.
    activeView.current = { source };
    return () => { activeView.current = undefined; };
  }, [source]);
  const messages = useRead(read, 12_000, invalidation);
  const visible = messages.data && allowsRun(runId, messages.data.epoch) ? messages.data.messages : undefined;
  return (
    <View style={styles.detailSection}>
      <Text accessibilityRole="header" style={styles.name}>运行输出</Text>
      {messages.error && <Text accessibilityRole="alert" style={styles.notice}>
        {messages.error === 'missing' || messages.error === 'forbidden'
          ? '当前账号无法查看这次运行的输出。' : '暂时无法更新运行输出。'}
      </Text>}
      {visible?.length === 0 && <Text style={styles.body}>暂无文本输出。</Text>}
      {visible?.map(([seq, content]) => (
        <RunOutputParagraph key={seq} seq={seq} content={content} />
      ))}
    </View>
  );
}

function RunDetails({ run, selectedRuntimeId, devices, connection, workspace, issueId, invalidation,
  verifyRun, allowsRun, revokeRunAccess }: RunAccess & {
  run: Run; selectedRuntimeId?: string | null; devices?: Devices; connection: WorkspaceConnection;
  workspace: Workspace; issueId: string; invalidation: number;
}) {
  const { styles } = useContext(ThemeContext);
  const reportedRuntime = devices?.runtimes.find((item) => item.id === run.runtimeId);
  return (
    <View style={styles.form}>
      <View style={styles.detailSection}>
        <Text accessibilityRole="header" style={styles.name}>运行状态 · {statusName(run.status)}</Text>
        <Text selectable style={styles.body}>Run ID {run.id}</Text>
        {!!run.agentId && <Text selectable style={styles.body}>智能体 ID {run.agentId}</Text>}
        {!!selectedRuntimeId && <Text selectable style={styles.body}>提交时所选 Runtime {selectedRuntimeId}</Text>}
        {selectedRuntimeId === null && <Text style={styles.body}>同一智能体有多条可能关联的设备记录，提交时所选 Runtime 无法唯一确定。</Text>}
        <Text selectable style={styles.label}>
          {run.runtimeId
            ? `${run.startedAt ? '服务端记录的执行 Runtime' : '当前运行记录中的 Runtime'}\n${reportedRuntime ? reportedRuntime.name + '\n' : ''}${run.runtimeId}`
            : '执行设备未知'}
        </Text>
        {!!run.runtimeId && !run.startedAt && <Text style={styles.body}>该记录尚无开始执行时间。</Text>}
        {!!selectedRuntimeId && !!run.runtimeId && run.runtimeId !== selectedRuntimeId && (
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
        invalidation={invalidation} verifyRun={verifyRun} allowsRun={allowsRun} revokeRunAccess={revokeRunAccess} />
    </View>
  );
}

function DispatchChoice({ label, status, selected, disabled, onPress }: {
  label: string; status?: string; selected: boolean; disabled: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={status ? `${label} · ${status}` : label}
      accessibilityState={{ selected, disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [
        styles.listRow, selected && styles.selectedRow, pressed && styles.pressed, disabled && styles.disabled,
      ]}>
      <View style={styles.rowMeta}>
        <Text style={styles.rowTitle}>{label}</Text>
        {!!status && <Text style={styles.rowCaption}>{status}</Text>}
      </View>
    </Pressable>
  );
}

export function IssueScreen({
  workspace, connection, userId, issueId, runId, onRun, invalidation, dispatchStorage, storageKey,
  devices, devicesFresh, setDispatching, onInvalidate, projectId, projectError, resources,
}: IssueScreenProps) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => getIssue(connection, workspace, issueId, projectId),
    [connection, workspace, issueId, projectId]);
  const snapshot = useRead(read, 12_000, invalidation);
  const issue = snapshot.data;
  const refreshIssue = snapshot.refresh;
  const readCurrentIssue = useCallback(async () => {
    const result = await refreshIssue();
    if (!result) throw new AuthError('sessionChange');
    if ('error' in result) throw new AuthError(result.error);
    return result.data;
  }, [refreshIssue]);
  const verifyIssueProject = useCallback(async () => {
    // Comments, runs and messages carry an issue ID but no project ID. Check
    // the issue after each response so newly moved content cannot use the old scope.
    const current = await readCurrentIssue();
    if (current.id !== issueId || (current.projectId ?? null) !== projectId) throw new AuthError('missing');
  }, [readCurrentIssue, issueId, projectId]);
  const verifyProject = projectId || projectId === null ? verifyIssueProject : undefined;
  const previewView = useMemo(() => ({ workspace, connection, userId, issueId, projectId, actualProjectId: issue?.projectId }),
    [workspace, connection, userId, issueId, projectId, issue?.projectId]);
  const [statusPreview, setStatusPreview] = useState<typeof previewView>();
  const scopeUnavailable = !!snapshot.error || !!projectError;
  const scopeLost = [snapshot.error, projectError].some((error) => error && !isRetryableReadError(error));
  const canOpenPreview = !!issue && !runId && !scopeUnavailable;
  const previewScope = issue && !runId && !scopeLost ? {
    workspace, connection, userId, issue, agents: devices?.agents, invalidation,
    refreshIssue: readCurrentIssue, statusLabel: workflowLabel, onRetry: onInvalidate,
  } : undefined;
  useLayoutEffect(() => {
    if (statusPreview && (statusPreview !== previewView || !canOpenPreview)) setStatusPreview(undefined);
  }, [statusPreview, previewView, canOpenPreview]);

  return (
    <View style={styles.form}>
      {issue && <View style={styles.detailSummary}>
        <View style={styles.rowMeta}>
          <Text style={styles.rowCaption}>{issue.identifier}</Text>
          <Text style={styles.rowCaption}>议题状态 {workflowLabel(issue.status, issue.statusName)}</Text>
        </View>
        <Text accessibilityRole="header" style={styles.detailTitle}>{issue.title}</Text>
        {!!issue.assigneeId && <Text selectable style={styles.body}>
          当前指派 {devices?.agents.find((agent) => agent.id === issue.assigneeId)?.name || issue.assigneeId}
        </Text>}
        {!runId && !!issue.description && <Text selectable style={styles.body}>{issue.description}</Text>}
      </View>}
      <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
      {canOpenPreview && previewScope && <View style={styles.actions}>
        <Button title="预览状态流转" secondary onPress={() => setStatusPreview(previewView)} />
        {statusPreview === previewView && <IssuePreview action={{ kind: 'status' }} scope={previewScope}
          onClose={() => setStatusPreview(undefined)} />}
      </View>}
      {canOpenPreview && resources && <Button title={resources.open ? '收起附件与关联' : '附件与关联'}
        secondary disabled={resources.disabled} onPress={resources.toggle} />}
      {canOpenPreview && issue && resources?.open && <IssueResources key={`${issue.id}:${issue.projectId ?? ''}`}
        workspace={workspace} connection={connection} invalidation={invalidation} issue={issue}
        disabled={resources.disabled} refreshIssue={readCurrentIssue} onIssue={resources.onIssue} />}
      {issue && (!verifyProject || !snapshot.error) && (
        <IssueRuns key={`runs:${issue.id}:${issue.projectId ?? ''}`} issue={issue} issueSnapshot={snapshot}
          workspace={workspace} connection={connection} userId={userId} issueId={issueId}
          runId={runId} onRun={onRun} invalidation={invalidation} dispatchStorage={dispatchStorage}
          storageKey={storageKey} devices={devices} devicesFresh={devicesFresh}
          setDispatching={setDispatching} onInvalidate={onInvalidate} projectFresh={!projectError}
          verifyProject={verifyProject} />
      )}
      {issue && !runId && (!verifyProject || !snapshot.error || isRetryableReadError(snapshot.error)) && (
        <IssueComments key={`comments:${issue.id}:${issue.projectId ?? ''}`} connection={connection} workspace={workspace}
          issueId={issueId} invalidation={invalidation} verifyProject={verifyProject} previewScope={previewScope}
          previewView={previewView} scopeUnavailable={scopeUnavailable} hideDiscussion={!!verifyProject && !!snapshot.error} />
      )}
    </View>
  );
}

type IssueScreenProps = {
  workspace: Workspace; connection: WorkspaceConnection; userId: string; issueId: string;
  runId: string; onRun: (id: string) => void; invalidation: number; dispatchStorage: SessionStorage;
  storageKey: string; devices?: Devices; devicesFresh: boolean;
  setDispatching: (value: boolean) => void; onInvalidate: () => void;
  projectId?: string | null; projectError?: AuthError['kind'];
  resources?: {
    open: boolean; disabled: boolean; toggle: () => void;
    onIssue: (id: string, projectId: string | null) => void;
  };
};

function IssueRuns({
  workspace, connection, userId, issueId, runId, onRun, invalidation, dispatchStorage, storageKey,
  devices, devicesFresh, setDispatching, onInvalidate, issue, issueSnapshot, projectFresh, verifyProject,
}: IssueScreenProps & {
  issue: Issue; issueSnapshot: ReturnType<typeof useRead<Issue>>; verifyProject?: () => Promise<void>; projectFresh: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const [runtimeId, setRuntimeId] = useState('');
  const [target, setTarget] = useState<DispatchTarget>();
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const runOpening = useRef(0);
  const read = useCallback(async () => {
    const detail = await readIssueRuns(connection, workspace, issueId);
    // A journal error blocks mutation while the server's issue and run history remain readable.
    try {
      return { ...detail, intent: await readIntent(dispatchStorage), storageFailed: false };
    } catch {
      return { ...detail, intent: undefined, storageFailed: true };
    }
  }, [connection, workspace, issueId, dispatchStorage]);
  const snapshot = useRead(read, 12_000, invalidation, verifyProject);
  const { refresh, getCurrent, revoke } = snapshot;
  const detail = snapshot.data;
  const intent = detail?.intent;
  const run = !snapshot.error && detail?.runs.find((item) => item.id === runId);
  const runtime = devices?.runtimes.find((item) => item.id === runtimeId);
  const candidate = issue && intent ? matchingRun(intent, issue, detail.runs, userId) : undefined;
  const recovery = detail && intent ? dispatchRecovery(intent, { ...detail, issue }) : undefined;
  const scopeUnavailable = !!issueSnapshot.error || !projectFresh;
  useLayoutEffect(() => () => { runOpening.current += 1; }, [runId, scopeUnavailable]);
  const canClose = recovery === 'finish' && !snapshot.error && !scopeUnavailable;
  const shouldReconcile = intent?.outcome === 'unconfirmed' || intent?.outcome === 'closed';
  const selectedTarget = target && devices?.agents.find((agent) => agent.id === target.agentId);
  const issueBlock = scopeUnavailable ? '无法确认当前议题状态。请刷新后重试。' :
    snapshot.error ? '无法读取运行历史。请刷新后重试。' :
    !detail ? '正在读取运行历史。' :
    detail.storageFailed ? '无法读取本机派发记录。刷新后才能继续派发。' :
    intent && intent.outcome !== 'rejected' && recovery !== 'resume' ? '请先核对派发记录。' :
    !unassigned(issue) || detail.active.length > 0 ? '此议题已指派、有活动运行，或指派状态未知。' : '';
  const deviceBlock = !devicesFresh ? '无法确认可用设备。请刷新后重试。' : '';
  const canDispatch = !issueBlock && !deviceBlock;
  const targetBlock = !target ? '' : issueBlock || deviceBlock ||
    (!runtime?.selectable || !selectedTarget?.callable || selectedTarget.runtimeId !== target.runtimeId ||
      runtime.id !== target.runtimeId ? '设备、智能体绑定或调用权限已变化，请重新选择。' :
      runtime.status !== 'online' ? '所选设备当前不在线。' : '');
  const selectableRuntimes = devices?.runtimes.filter((item) => item.selectable) ?? [];
  const callableAgents = devices?.agents.filter((agent) => agent.callable && agent.runtimeId === runtimeId) ?? [];

  const shouldCloseRun = !!runId && (isAccessError(snapshot.error) || (!snapshot.error && !!detail && !run));
  useLayoutEffect(() => {
    if (shouldCloseRun) onRun('');
  }, [shouldCloseRun, onRun]);

  const getIssueRead = issueSnapshot.getCurrent;
  const allowsRun = useCallback((id: string, epoch: number) => {
    const current = getCurrent();
    const currentIssue = getIssueRead().result;
    return projectFresh && currentIssue && 'data' in currentIssue && currentIssue.data.id === issueId &&
      currentIssue.data.projectId === issue.projectId && current.epoch === epoch &&
      current.result && 'data' in current.result && current.result.data.runs.some((item) => item.id === id);
  }, [getCurrent, getIssueRead, issueId, issue.projectId, projectFresh]);
  const verifyRun = useCallback(async (id: string, epoch = getCurrent().epoch) => {
    if (!allowsRun(id, epoch)) throw new AuthError('missing');
    const result = await refresh();
    if (!result) throw new AuthError('sessionChange');
    if ('error' in result) throw new AuthError(result.error);
    if (!result.data.runs.some((item) => item.id === id) || !allowsRun(id, epoch)) {
      throw new AuthError('missing');
    }
    return epoch;
  }, [getCurrent, allowsRun, refresh]);
  const revokeRunAccess = useCallback((epoch: number, kind: 'forbidden' | 'missing') => {
    if (getCurrent().epoch !== epoch) return;
    revoke(kind);
    if (verifyProject) void verifyProject().catch(() => {});
  }, [getCurrent, revoke, verifyProject]);

  async function openRun(id: string) {
    if (busy || scopeUnavailable || snapshot.error) return;
    const opening = ++runOpening.current;
    const epoch = getCurrent().epoch;
    try {
      if (verifyProject) await verifyProject();
      if (opening !== runOpening.current) return;
      await verifyRun(id, epoch);
      if (opening === runOpening.current && !submitting.current && allowsRun(id, epoch)) onRun(id);
    } catch {
      // The verification reads report errors through their respective sections.
    }
  }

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
      await Promise.all([issueSnapshot.refresh(), snapshot.refresh()]);
      onInvalidate();
      submitting.current = false;
      setBusy(false);
      setDispatching(false);
    }
  }

  function confirm() {
    const current = getCurrent().result;
    if (!target || !issue || targetBlock || !current || 'error' in current) return;
    void runAction(async () => {
      const receipt = await dispatchIssue({
        connection, workspace, userId, issue, target, key: storageKey, storage: dispatchStorage,
        foreground: () => AppState.currentState === 'active',
      });
      if (receipt.outcome === 'rejected') {
        setRuntimeId('');
        setNotice(rejectionNotice(receipt.reason));
      }
    });
  }

  function closeAttempt() {
    const current = getCurrent().result;
    if (!issue || !intent || !canClose || snapshot.loading || issueSnapshot.loading || !current || 'error' in current) return;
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
      {!runId && <Text accessibilityRole="header" style={styles.name}>运行历史</Text>}
      <ReadStatus {...snapshot} label="运行历史" onRefresh={() => void snapshot.refresh()} />
      {runId ? run ? (
        <RunDetails key={run.id} run={run} selectedRuntimeId={
          candidate?.run.id === run.id ? candidate.selectedRuntimeId ?? null : undefined
        }
          devices={devices} connection={connection} workspace={workspace} issueId={issueId}
          invalidation={invalidation} verifyRun={verifyRun} allowsRun={allowsRun} revokeRunAccess={revokeRunAccess} />
      ) : !snapshot.error && detail && <Text style={styles.body}>当前记录中找不到这次运行。</Text> : (
        <>
          {notice !== '' && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
          {!target && detail?.storageFailed && <Text accessibilityRole="alert" style={styles.notice}>
            无法读取本机派发记录。刷新后才能继续派发。
          </Text>}
          {!target && !issueBlock && deviceBlock !== '' && <Text accessibilityRole="alert" style={styles.notice}>
            {deviceBlock}
          </Text>}
          {intent && <View style={styles.detailSection}>
            <Text accessibilityRole="header" style={styles.name}>{outcomeNames[intent.outcome]}</Text>
            {shouldReconcile || intent.previous?.length ? dispatchAttempts(intent).map((attempt) => (
              <Text selectable key={attempt.revision} style={styles.body}>
                议题修订 {attempt.revision} · 智能体 {attempt.agentId} · Runtime {attempt.runtimeId}
              </Text>
            )) : <Text selectable style={styles.body}>提交时所选 Runtime {intent.runtimeId}</Text>}
            {intent.outcome === 'rejected' || intent.outcome === 'closed' ?
              (!notice && (intent.outcome === 'rejected' || intent.reason !== '') &&
                <Text style={styles.body}>{rejectionNotice(intent.reason)}</Text>) :
              intent.reason !== '' && <Text selectable style={styles.body}>服务端原因 {intent.reason}</Text>}
            {intent.outcome !== 'rejected' && intent.outcome !== 'closed' && devicesFresh &&
              (!devices?.runtimes.some((item) => item.id === intent.runtimeId && item.selectable) ||
              !devices.agents.some((agent) => agent.callable && agent.id === intent.agentId &&
              agent.runtimeId === intent.runtimeId)) && <Text accessibilityRole="alert" style={styles.notice}>
              当前绑定或可用权限已变更，原目标可能已不可用。请核对运行记录中的 Runtime。
            </Text>}
            {candidate ? <Button secondary title="查看可能关联的运行"
              disabled={busy || !!snapshot.error || scopeUnavailable} onPress={() => void openRun(candidate.run.id)} /> :
              (intent.outcome === 'queued' || intent.outcome === 'coalesced') &&
                <Text style={styles.body}>目前无法唯一关联到本次提交的 run，请查看议题运行历史。</Text>}
            {shouldReconcile && recovery !== 'resume' && <View style={styles.field}>
              <Text accessibilityRole="header" style={styles.label}>恢复派发</Text>
              <Text style={styles.body}>
                在电脑端按议题编号核对指派、运行历史和上方列出的 Runtime。发现已启动的运行时，跟进该次运行。
              </Text>
              {recovery === 'needsNewRevision' && <Text style={styles.body}>
                议题仍是旧修订号。确认没有旧运行后，请管理员确认旧请求已结束，或确认部署会原子拒绝旧修订号的写入。然后在网页或桌面端只改标题并保存，再回到这里刷新。
              </Text>}
              {canClose && <>
                <Text style={styles.body}>
                  议题版本已更新，指派和运行记录仍与提交前相符。确认旧请求已结束，或确认服务端会原子拒绝旧修订号后，可以结束本机尝试并重新选择目标。
                </Text>
                <Button title="已核对，结束旧尝试" secondary
                  disabled={busy || snapshot.loading || issueSnapshot.loading} onPress={closeAttempt} />
              </>}
              {!candidate && <Text style={styles.body}>
                旧请求仍无法确认时，保留记录并请管理员核查。可返回议题列表，用新议题验证独立的测试任务。
              </Text>}
            </View>}
          </View>}
          {canDispatch && <View style={styles.detailSection}>
            <Text accessibilityRole="header" style={styles.name}>派发到设备</Text>
            {selectableRuntimes.length ? <View style={styles.rowGroup}>
              {selectableRuntimes.map((item) => <DispatchChoice key={item.id}
                label={item.name} status={runtimeStatus(item)}
                selected={item.id === runtimeId} disabled={busy || item.status !== 'online'}
                onPress={() => { setRuntimeId(item.id); setTarget(undefined); }} />)}
            </View> : <Text style={styles.body}>暂无获授权的设备。</Text>}
            {runtime && (callableAgents.length ? <View style={styles.field}>
              <Text accessibilityRole="header" style={styles.label}>选择智能体</Text>
              <View style={styles.rowGroup}>
                {callableAgents.map((agent) => <DispatchChoice key={agent.id} label={agent.name}
                  selected={target?.agentId === agent.id} disabled={busy || runtime.status !== 'online'}
                  onPress={() => setTarget({ agentId: agent.id, runtimeId })} />)}
              </View>
            </View> : <Text style={styles.body}>此设备暂无可调用的绑定智能体。</Text>)}
          </View>}
          {target && issue && <View style={styles.confirmation}>
            <Text accessibilityRole="header" style={styles.name}>确认派发</Text>
            <Text style={styles.label}>{workspace.name} · {issue.identifier} · {issue.title}</Text>
            <Text style={styles.label}>{selectedTarget?.name || target.agentId} → {runtime?.name || target.runtimeId}</Text>
            <Text selectable style={styles.body}>Runtime ID {target.runtimeId}</Text>
            <Text style={styles.body}>服务端按智能体绑定安排运行。派发期间改绑可能迁移排队任务。</Text>
            {!busy && targetBlock !== '' && <Text accessibilityLiveRegion="polite" style={styles.notice}>
              {targetBlock}
            </Text>}
            <View style={styles.actions}>
              <Button title={busy ? '正在提交并核对…' : '确认并派发'}
                disabled={busy || !!targetBlock} onPress={confirm} />
              <Button title="返回选择" secondary disabled={busy} onPress={() => setTarget(undefined)} />
            </View>
          </View>}
          {detail && <View style={styles.detailSection}>
            {detail.runs.length === 0 && <Text style={styles.body}>暂无运行记录。</Text>}
            {detail.runs.map((item) => (
              <Pressable key={item.id} accessibilityRole="button"
                accessibilityLabel={`${statusName(item.status)} · ${item.id}`}
                accessibilityState={{ disabled: busy || !!snapshot.error || scopeUnavailable }}
                disabled={busy || !!snapshot.error || scopeUnavailable}
                onPress={() => void openRun(item.id)} style={({ pressed }) => [
                  styles.listRow, pressed && styles.pressed, (busy || !!snapshot.error) && styles.disabled,
                ]}>
                <Text style={[styles.rowTitle, item.status === 'failed' && styles.errorStatus,
                  item.status === 'completed' && styles.positiveStatus]}>{statusName(item.status)}</Text>
                <Text style={styles.rowCaption}>{item.id}</Text>
              </Pressable>
            ))}
          </View>}
        </>
      )}
    </View>
  );
}
