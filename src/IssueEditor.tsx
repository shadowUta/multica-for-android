import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { AppState, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { IssueFieldPicker, type FieldLabels } from './IssueFieldPicker';
import { priorities, UnconfirmedIssueChange, updateIssue, type IssueEdits, type IssueWriteScope } from './issueMutations';
import { getIssue, type Issue } from './issues';
import { useRead } from './useRead';
import type { SessionStorage } from './session';
import { useWorkspaceForm } from './useWorkspaceForm';
import { previewStatus, readPreviewMember } from './workflowPreviews';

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

export type IssueDraftStorage = { origin: string; storageFor: (key: string) => SessionStorage };
type EditorProps = { scope: IssueWriteScope; issue: Issue; draftStorage: IssueDraftStorage; invalidation: number;
  onChanged: (issue: Issue) => void; onRefresh: () => void };

export function IssueEditor({ scope, issue, draftStorage, invalidation, onChanged, onRefresh }: EditorProps) {
  const { styles } = useContext(ThemeContext);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const { connection, workspace, userId } = scope;
  const check = useCallback(async () => {
    const member = await readPreviewMember(connection, workspace, userId);
    if (!['owner', 'admin', 'member'].includes(member.role)) throw new AuthError('forbidden');
    return getIssue(connection, workspace, issue.id, issue.projectId ?? null);
  }, [connection, workspace, userId, issue.id, issue.projectId, draftStorage.origin]);
  const access = useRead(check, 12_000, invalidation, undefined, open);
  const latest = access.data && (issue.revision ?? 0) > (access.data.revision ?? 0) ? issue : access.data;
  return <View style={styles.field}>
    {!open ? <Button secondary title="编辑议题" disabled={!issue.revision} onPress={() => { setNotice(''); setOpen(true); }} /> :
      (!latest || access.error) ? <>
        <ReadStatus {...access} label="编辑权限" onRefresh={() => void access.refresh()} />
        <Button secondary title="关闭编辑" onPress={() => setOpen(false)} />
      </> : <IssueEditForm key={JSON.stringify([draftStorage.origin, workspace.id, userId, issue.id])} scope={scope} issue={latest} draftStorage={draftStorage} onClose={() => setOpen(false)}
        onSaved={result => { setOpen(false); setNotice('议题修改已保存。'); onChanged(result); }}
        onRecheck={async error => {
          if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing' || error.kind === 'signedOut')) {
            access.revoke(error.kind === 'missing' ? 'missing' : 'forbidden');
          } else {
            await access.refresh();
          }
          onRefresh();
        }} />}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </View>;
}

const emptyIssueDraft = { revision: '', hasTitle: '', title: '', hasDescription: '', description: '',
  hasProject: '', projectId: '', projectName: '', priority: '', hasAssignee: '', assigneeId: '', assigneeType: '', assigneeName: '' };
type Fields = typeof emptyIssueDraft;

function issueEdits(fields: Fields): IssueEdits {
  const assignee = fields.assigneeType === 'member' || fields.assigneeType === 'agent' || fields.assigneeType === 'squad'
    ? { type: fields.assigneeType, id: fields.assigneeId, name: fields.assigneeName } as const : null;
  return { ...(fields.hasTitle && { title: fields.title }), ...(fields.hasDescription && { description: fields.description }),
    ...(fields.hasProject && { projectId: fields.projectId }), ...(fields.priority && { priority: fields.priority }),
    ...(fields.hasAssignee && { assignee }) };
}

function IssueEditForm({ scope, issue, draftStorage, onClose, onSaved, onRecheck }: {
  scope: IssueWriteScope; issue: Issue; draftStorage: IssueDraftStorage;
  onClose: () => void; onSaved: (issue: Issue) => void; onRecheck: (error: unknown) => Promise<void>;
}) {
  const { styles } = useContext(ThemeContext);
  const titleStyle = useWorkspaceTextStyle(styles.input);
  const descriptionStyle = useWorkspaceTextStyle([styles.input, styles.descriptionInput]);
  const draft = useWorkspaceForm({ ...scope, ...draftStorage }, 'issue.edit/' + issue.id, emptyIssueDraft);
  const fields = draft.value;
  const edits = issueEdits(fields);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const live = useRef(false);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const changed = Object.keys(edits).length > 0;
  const stale = changed && Number(fields.revision) !== issue.revision;
  const priorityName = (value?: string) => priorities[value as keyof typeof priorities] ?? value ?? '无优先级';
  const labels: FieldLabels = {
    projectId: fields.hasProject ? fields.projectName : issue.projectId || '无项目',
    assignee: fields.hasAssignee ? fields.assigneeName : issue.assigneeId || '无指定负责人',
    priority: priorityName(edits.priority ?? issue.priority),
  };
  function change(patch: Partial<Fields>) {
    setNotice(''); setReview(false);
    draft.change({ revision: changed ? fields.revision : String(issue.revision), ...patch });
  }
  const comparisons = [
    edits.title !== undefined && { label: '标题', remote: issue.title, local: edits.title, reset: { hasTitle: '' } },
    edits.description !== undefined && { label: '描述', remote: issue.description || '', local: edits.description, reset: { hasDescription: '' } },
    edits.projectId !== undefined && { label: '项目', remote: issue.projectId || '无项目', local: fields.projectName, reset: { hasProject: '' } },
    edits.priority !== undefined && { label: '优先级', remote: priorityName(issue.priority), local: priorityName(edits.priority), reset: { priority: '' } },
    edits.assignee !== undefined && { label: '负责人', remote: issue.assigneeId || '无指定负责人', local: fields.assigneeName, reset: { hasAssignee: '' } },
  ].filter(value => !!value);

  async function commit() {
    if (!review || stale || !changed || working.current || !draft.ready || !issue.revision) return;
    working.current = true; setBusy(true);
    try {
      const saved = await draft.flush();
      const result = await updateIssue(scope, issue, edits, () => live.current && AppState.currentState === 'active');
      await draft.clear(saved);
      if (live.current) onSaved(result);
    } catch (error) {
      if (live.current) {
        setReview(false);
        setNotice(error instanceof AuthError && error.kind === 'conflict' ? '服务端议题已更新，请核对最新版本和本机草稿。' : changeError(error));
        await onRecheck(error);
      }
    } finally { working.current = false; if (live.current) setBusy(false); }
  }
  if (!draft.ready) return <View style={styles.field}>
    <Text style={styles.body}>{draft.error || '正在读取本机草稿…'}</Text>
    {!!draft.error && <Button secondary title="重试读取草稿" onPress={draft.retry} />}
    <Button secondary title="关闭编辑" onPress={onClose} />
  </View>;
  return <>
    <Text accessibilityRole="header" style={styles.label}>{stale ? '核对并发修改' : review ? '确认议题修改' : '编辑议题'}</Text>
    {stale && <Text style={styles.notice}>服务端已更新到修订 {issue.revision}。请核对以下字段。未修改的字段沿用服务端最新值。</Text>}
    {(stale || review) && comparisons.map(row => <View key={row.label} style={styles.field}>
      <Text style={styles.label}>{row.label}</Text>
      {stale && <><Text style={styles.label}>服务端{row.label}</Text><Text selectable style={styles.body}>{row.remote || '空'}</Text></>}
      <Text style={styles.label}>草稿{row.label}</Text><Text selectable style={styles.body}>{row.local || '空'}</Text>
      {stale && <Button secondary title={'采用服务端' + row.label} onPress={() => change(row.reset)} />}
    </View>)}
    {(!review || stale) && <>
      <TextInput accessibilityLabel="编辑议题标题" {...titleStyle} value={edits.title ?? issue.title}
        onChangeText={title => change({ hasTitle: title !== issue.title ? '1' : '', title })} />
      <TextInput accessibilityLabel="编辑议题描述" multiline {...descriptionStyle} value={edits.description ?? issue.description ?? ''}
        onChangeText={description => change({ hasDescription: description !== (issue.description ?? '') ? '1' : '', description })} />
      <IssueFieldPicker scope={scope} fields={edits} labels={labels} includeStatus={false} onChange={(value, display) => {
        if (value.projectId !== undefined) change({ hasProject: value.projectId !== (issue.projectId ?? '') ? '1' : '',
          projectId: value.projectId, projectName: display.projectId ?? value.projectId });
        if (value.priority !== undefined) change({ priority: value.priority !== issue.priority ? value.priority : '' });
        if (value.assignee !== undefined) change({ hasAssignee: value.assignee?.id !== (issue.assigneeId || undefined) ||
          value.assignee?.type !== (issue.assigneeType || undefined) ? '1' : '', assigneeId: value.assignee?.id ?? '',
          assigneeType: value.assignee?.type ?? '', assigneeName: display.assignee ?? '无指定负责人' });
      }} />
      <Button title={stale ? '已核对，使用最新修订' : '核对修改'} disabled={busy || !changed || !issue.revision || !(edits.title ?? issue.title).trim()}
        onPress={() => { if (stale) draft.change({ revision: String(issue.revision) }); setReview(true); setNotice(''); }} />
    </>}
    {review && !stale && <>
      <Text style={styles.body}>{issue.identifier} · 修订 {issue.revision}</Text>
      {(edits.projectId !== undefined || edits.assignee !== undefined) && <Text style={styles.notice}>项目或负责人变更可能触发工作流和智能体运行。</Text>}
      <Button title={busy ? '正在保存…' : '确认保存修改'} disabled={busy} onPress={() => void commit()} />
      <Button secondary title="返回修改" disabled={busy} onPress={() => setReview(false)} />
    </>}
    <Button secondary title="关闭编辑" disabled={busy} onPress={onClose} />
    {draft.entry && <Button secondary title="放弃本机修改" disabled={busy} onPress={() => {
      void draft.clear(draft.entry).then(onClose, () => { if (live.current) setNotice('无法清除本机草稿。'); });
    }} />}
    {!!draft.error && <><Text style={styles.notice}>{draft.error}</Text><Button secondary title="重新保存草稿" onPress={draft.retry} /></>}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </>;
}
