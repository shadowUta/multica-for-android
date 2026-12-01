import { ReadingBody } from './ReadingBody';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { type HostInstance, View } from 'react-native';
import { AuthError } from './auth';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { RunOutputParagraphContext } from './IssueDetailScroll';
import { loadRunMessages, type Run } from './issues';
import { RunCommandActions } from './RunCommandActions';
import type { RunCommandJournal } from './runControls';
import { isAccessError, useRead } from './useRead';
import type { Devices, Workspace, WorkspaceConnection } from './workspaces';

const messagePageSize = 30;
const statusNames: Record<string, string> = {
  queued: '已排队', dispatched: '设备已领取', running: '运行中', completed: '成功',
  failed: '失败', deferred: '已暂缓', waiting_local_directory: '等待本地目录',
  waiting_capacity: '等待执行容量', pending: '等待调度', cancelled: '已取消',
};

export function runStatusName(status: string) {
  return Object.hasOwn(statusNames, status) ? statusNames[status] : status;
}

type RunSnapshot = Pick<ReturnType<typeof useRead<{ runs: Run[] }>>, 'getCurrent' | 'refresh' | 'revoke'>;
const inScope = () => true;

export function useRunAccess(
  { getCurrent, refresh, revoke }: RunSnapshot,
  scopeAllows = inScope,
  verifyIssue?: () => Promise<void>,
  verifyAfterRefresh = false,
): RunAccess {
  const allowsRun = useCallback((id: string, epoch: number) => {
    const current = getCurrent();
    return scopeAllows() && current.epoch === epoch && current.result && 'data' in current.result &&
      current.result.data.runs.some((run) => run.id === id);
  }, [getCurrent, scopeAllows]);
  const verifyRun = useCallback(async (id: string, epoch = getCurrent().epoch) => {
    // A successful refresh is required even if the previous read failed transiently.
    if (getCurrent().epoch !== epoch) throw new AuthError('missing');
    const result = await refresh();
    if (!result) throw new AuthError('sessionChange');
    if ('error' in result) throw new AuthError(result.error);
    if (verifyAfterRefresh && verifyIssue) await verifyIssue();
    if (!allowsRun(id, epoch)) throw new AuthError('missing');
    return epoch;
  }, [getCurrent, refresh, allowsRun, verifyAfterRefresh, verifyIssue]);
  const revokeRunAccess = useCallback((epoch: number, kind: 'forbidden' | 'missing') => {
    if (getCurrent().epoch !== epoch) return;
    revoke(kind);
    if (verifyIssue) void verifyIssue().catch(() => {});
  }, [getCurrent, revoke, verifyIssue]);
  return { verifyRun, allowsRun, revokeRunAccess };
}

function RunOutputParagraph({ runId, seq, content }: { runId: string; seq: number; content: string }) {
  const setParagraph = useContext(RunOutputParagraphContext);
  const ref = useCallback((node: HostInstance | null) => { setParagraph(seq, node); }, [seq, setParagraph]);
  return <ReadingBody log anchorRef={ref} item={`log:${runId}:${seq}`} label={`运行输出 ${seq}`} source={content} />;
}

type RunAccess = {
  verifyRun: (id: string, epoch?: number) => Promise<number>;
  allowsRun: (id: string, epoch: number) => boolean | undefined;
  revokeRunAccess: (epoch: number, kind: 'forbidden' | 'missing') => void;
};

function RunMessages({ connection, workspace, issueId, runId, invalidation, verifyRun, allowsRun,
  onOutputDenied, accessLost, children }: Pick<RunAccess, 'verifyRun' | 'allowsRun'> & {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; runId?: string; invalidation: number;
  onOutputDenied?: RunAccess['revokeRunAccess']; accessLost?: boolean; children: ReactNode;
}) {
  const { styles } = useContext(ThemeContext);
  const source = useMemo(() => ({ connection, workspace, issueId, runId, verifyRun, allowsRun, onOutputDenied }),
    [connection, workspace, issueId, runId, verifyRun, allowsRun, onOutputDenied]);
  const activeView = useRef<{ source: typeof source }>(undefined);
  const [visibleCount, setVisibleCount] = useState(messagePageSize);
  useLayoutEffect(() => {
    if (accessLost) setVisibleCount(messagePageSize);
  }, [accessLost]);
  const read = useCallback(async () => {
    const { connection, workspace, issueId, runId, verifyRun, allowsRun, onOutputDenied } = source;
    const view = activeView.current;
    const checkView = () => {
      if (view?.source !== source || activeView.current !== view) throw new AuthError('sessionChange');
    };
    checkView();
    if (!runId) throw new AuthError('sessionChange');
    try {
      const epoch = await verifyRun(runId);
      checkView();
      if (!allowsRun(runId, epoch)) throw new AuthError('missing');
      let messages: Awaited<ReturnType<typeof loadRunMessages>>;
      try {
        messages = await loadRunMessages(connection, workspace, issueId, runId);
      } catch (error) {
        checkView();
        if (error instanceof AuthError && isAccessError(error.kind)) onOutputDenied?.(epoch, error.kind);
        throw error;
      }
      checkView();
      await verifyRun(runId, epoch);
      checkView();
      return { epoch, messages };
    } catch (error) {
      checkView();
      if (error instanceof AuthError && isAccessError(error.kind)) setVisibleCount(messagePageSize);
      throw error;
    }
  }, [source]);
  useLayoutEffect(() => {
    // A response may only affect the view and read source that started it.
    activeView.current = { source };
    return () => { activeView.current = undefined; };
  }, [source]);
  const messages = useRead(read, 12_000, invalidation, undefined, !!runId);
  if (!runId) return null;
  const visible = messages.data && allowsRun(runId, messages.data.epoch) ? messages.data.messages : undefined;
  return <>
    {/* History metadata and output use the same authorization, including when a refresh is pending. */}
    {visible && children}
    <View style={styles.detailSection}>
      <ReadStatus {...messages} heading="运行输出" label="输出" onRefresh={() => void messages.refresh()} />
      {visible?.length === 0 && <EmptyState>暂无运行消息。</EmptyState>}
      {!!visible?.length && <Text style={styles.body}>
        已显示 {Math.min(visibleCount, visible.length)} / {visible.length} 条消息
      </Text>}
      {visible && visible.length > visibleCount && <Button title="更早的消息" secondary
        onPress={() => setVisibleCount((count) => count + messagePageSize)} />}
      {visible?.slice(-visibleCount).map(([seq, content]) => (
        <RunOutputParagraph key={seq} runId={runId} seq={seq} content={content} />
      ))}
    </View>
  </>;
}

export function RunDetails({ run, selectedRuntimeId, devices, connection, workspace, issueId, invalidation,
  verifyRun, allowsRun, onOutputDenied, accessLost, summary, userId, runJournal }: Pick<RunAccess, 'verifyRun' | 'allowsRun'> & {
  run?: Run; selectedRuntimeId?: string | null; devices?: Devices; connection: WorkspaceConnection;
  workspace: Workspace; issueId: string; invalidation: number; onOutputDenied?: RunAccess['revokeRunAccess'];
  accessLost?: boolean; summary?: ReactNode; userId?: string; runJournal?: RunCommandJournal;
}) {
  const { styles } = useContext(ThemeContext);
  const reportedRuntime = devices?.runtimes.find((item) => item.id === run?.runtimeId);
  const runId = run?.id;
  const commandScope = useMemo(() => userId && runJournal && runId ?
    { connection, workspace, userId, issueId, runId, ...runJournal(issueId, runId) } : undefined,
  [connection, workspace, userId, issueId, runId, runJournal]);
  return (
    <View style={styles.form}>
      <RunMessages connection={connection} workspace={workspace} issueId={issueId} runId={run?.id}
        invalidation={invalidation} verifyRun={verifyRun} allowsRun={allowsRun} onOutputDenied={onOutputDenied}
        accessLost={accessLost}>
        {summary}
        {run && <View style={styles.detailSummary}>
          <Text accessibilityRole="header" style={[styles.name,
            run.status === 'completed' && styles.positiveStatus, run.status === 'failed' && styles.errorStatus]}>
            运行状态 · {runStatusName(run.status)}
          </Text>
          <Text selectable style={styles.body}>Run ID {run.id}</Text>
          {!accessLost && commandScope && <RunCommandActions key={commandScope.key} scope={commandScope} status={run.status}
            verify={async () => { if (!allowsRun(run.id, await verifyRun(run.id))) throw new AuthError('missing'); }}
            refresh={() => { void verifyRun(run.id).catch(() => {}); }} />}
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
          {(!!run.startedAt || !!run.completedAt) && <View style={styles.rowMeta}>
            {!!run.startedAt && <Text style={styles.rowCaption}>开始 {run.startedAt}</Text>}
            {!!run.completedAt && <Text style={styles.rowCaption}>结束 {run.completedAt}</Text>}
          </View>}
          {!!run.retryOf && <Text selectable style={styles.body}>服务端重试自 {run.retryOf}</Text>}
          {!!run.reason && <Text selectable style={styles.label}>失败原因 {run.reason}</Text>}
          {!!run.error && <View style={styles.notice}><ReadingBody log source={run.error} label="运行错误" item={`error:${run.id}`} /></View>}
          {!!run.result && <ReadingBody source={run.result} label="运行结果" item={`result:${run.id}`} />}
        </View>}
      </RunMessages>
    </View>
  );
}
