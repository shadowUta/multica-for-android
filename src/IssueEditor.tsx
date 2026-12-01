import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { AppState, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { IssueFieldPicker, type FieldLabels } from './IssueFieldPicker';
import { priorities, UnconfirmedIssueChange, updateIssue, type IssueEdits, type IssueWriteScope } from './issueMutations';
import type { Issue } from './issues';
import { previewStatus } from './workflowPreviews';

function changeError(error: unknown) {
  if (error instanceof UnconfirmedIssueChange) return '尚未从服务确认修改。请刷新议题核对当前值。';
  if (error instanceof AuthError) {
    if (error.kind === 'conflict') return '议题已更新，请重新打开并核对最新内容。';
    if (error.kind === 'forbidden') return '当前账号无权修改此议题。';
    if (error.kind === 'missing') return '议题或项目已不可访问。';
    if (error.kind === 'request') return '服务拒绝了所选内容，请检查工作流或指派权限。';
  }
  return '修改未完成，请刷新议题后重新核对。';
}

export function ConfirmStatusChange({ scope, issue, target, handoff, disabled, onChanged }: {
  scope: IssueWriteScope; issue: Issue; target: string; handoff: Awaited<ReturnType<typeof previewStatus>>;
  disabled: boolean; onChanged: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const active = useRef(false);
  const live = useRef(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function commit() {
    if (active.current || disabled || done) return;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      const fresh = await previewStatus(scope.connection, scope.workspace, issue, target);
      if (fresh.handler?.type !== handoff.handler?.type || fresh.handler?.id !== handoff.handler?.id ||
          fresh.previousRuns !== handoff.previousRuns) throw new AuthError('conflict');
      await updateIssue(scope, issue, { status: target }, () => live.current && AppState.currentState === 'active');
      if (live.current) { setDone(true); setNotice('已核对目标状态。'); }
      onChanged();
    } catch (error) {
      if (live.current) { setNotice(changeError(error)); setDone(error instanceof UnconfirmedIssueChange); }
      onChanged();
    } finally {
      active.current = false;
      if (live.current) setBusy(false);
    }
  }
  return <>
    <Text style={styles.body}>确认后将更新状态。工作流可能调整负责人或启动运行。</Text>
    <Button title={busy ? '正在提交状态…' : '确认更改状态'} disabled={disabled || busy || done} onPress={() => void commit()} />
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </>;
}

export function IssueEditor({ scope, issue, onChanged, onRefresh }: {
  scope: IssueWriteScope; issue: Issue; onChanged: (issue: Issue) => void; onRefresh: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const titleStyle = useWorkspaceTextStyle(styles.input);
  const descriptionStyle = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const [base, setBase] = useState<Issue>();
  const [edits, setEdits] = useState<IssueEdits>({});
  const [labels, setLabels] = useState<FieldLabels>({});
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const changed = Object.keys(edits).length > 0;
  const stale = !!base && base.revision !== issue.revision;
  function open() {
    setBase(issue); setEdits({}); setReview(false); setNotice('');
    setLabels({ projectId: issue.projectId || '无项目', assignee: issue.assigneeId || '无指定负责人',
      priority: priorities[issue.priority as keyof typeof priorities] ?? issue.priority });
  }
  async function commit() {
    if (!base || !review || stale || working.current) return;
    working.current = true;
    setBusy(true);
    try {
      const result = await updateIssue(scope, base, edits, () => live.current && AppState.currentState === 'active');
      if (live.current) { setBase(undefined); setNotice('议题修改已保存。'); onChanged(result); }
    } catch (error) {
      if (live.current) {
        setNotice(changeError(error)); setReview(false);
        if (error instanceof UnconfirmedIssueChange || error instanceof AuthError && ['missing', 'forbidden'].includes(error.kind)) {
          setBase(undefined);
        }
        onRefresh();
      }
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  }
  return <View style={styles.field}>
    {!base ? <Button secondary title="编辑议题" disabled={!issue.revision} onPress={open} /> : <>
      <Text accessibilityRole="header" style={styles.label}>{review ? '确认议题修改' : '编辑议题'}</Text>
      {!review ? <>
        <TextInput accessibilityLabel="编辑议题标题" {...titleStyle} value={edits.title ?? base.title}
          onChangeText={(title) => setEdits({ ...edits, title })} />
        <TextInput accessibilityLabel="编辑议题描述" multiline {...descriptionStyle} value={edits.description ?? base.description ?? ''}
          onChangeText={(description) => setEdits({ ...edits, description })} />
        <IssueFieldPicker scope={scope} fields={edits} labels={labels} includeStatus={false}
          onChange={(change, display) => { setEdits({ ...edits, ...change }); setLabels({ ...labels, ...display }); }} />
        <Button title="核对修改" disabled={stale || !changed || !(edits.title ?? base.title).trim()}
          onPress={() => setReview(true)} />
      </> : <>
        <Text style={styles.body}>{base.identifier} · 修订 {base.revision}</Text>
        {edits.title !== undefined && <Text style={styles.body}>标题 · {edits.title}</Text>}
        {edits.description !== undefined && <Text style={styles.body}>描述 · {edits.description || '清空'}</Text>}
        {edits.projectId !== undefined && <Text style={styles.body}>项目 · {labels.projectId}</Text>}
        {edits.priority !== undefined && <Text style={styles.body}>优先级 · {labels.priority}</Text>}
        {edits.assignee !== undefined && <Text style={styles.body}>负责人 · {labels.assignee}</Text>}
        {(edits.projectId !== undefined || edits.assignee !== undefined) &&
          <Text style={styles.notice}>项目或负责人变更可能触发工作流和智能体运行。</Text>}
        <Button title={busy ? '正在保存…' : '确认保存修改'} disabled={busy || stale} onPress={() => void commit()} />
        <Button secondary title="返回修改" disabled={busy} onPress={() => setReview(false)} />
      </>}
      {stale && <Button secondary title="使用最新议题重新编辑" disabled={busy} onPress={open} />}
      <Button secondary title="关闭编辑" disabled={busy} onPress={() => setBase(undefined)} />
    </>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </View>;
}
