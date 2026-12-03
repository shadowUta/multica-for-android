import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { CollaborationIssuePicker } from './CollaborationIssuePicker';
import { issueReference } from './issueCollaboration';
import { AccessibilityInfo, AppState, Keyboard, Modal, ScrollView, TextInput, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AuthError } from './auth';
import { ExpiredCommentPreview, previewLocalComment, sameCommentDraft, sendComment, usesLocalContract, verifyCommentMember, type CommentAttempt, type CommentDelivery } from './commentDelivery';
import { readCommentDraft, saveCommentDraft } from './commentJournal';
import type { DiscussionComment } from './comments';
import { Button, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { previewComment, previewStatus, readPreviewMember } from './workflowPreviews';
import { listIssueStatuses, type Issue } from './issues';
import { isAccessError, isRetryableReadError, useRead } from './useRead';
import { markdownSummary, readMarkdown } from './reading';
import { restoreScreenReaderFocus } from './sidebarFocus';
import { LocalStatusPreview } from './LocalStatusPreview';
import { ConfirmStatusChange } from './IssueEditor';
import { localStatusEnabled, type StatusDelivery } from './statusDelivery';
import { steerableTurns } from './commentRunRouting';
import { useCommentPreferences } from './IssueEditingPreferences';
import type { Agent, Workspace, WorkspaceConnection } from './workspaces';

export type PreviewAction = { kind: 'status' } | {
  kind: 'comment'; parentId?: string;
};

type Preview = { revision: number; target: string } & (
  { kind: 'status'; value: Awaited<ReturnType<typeof previewStatus>> } |
  { kind: 'comment'; content: string; parentId: string | null; parent?: DiscussionComment; operation?: string; value: Awaited<ReturnType<typeof previewComment>>;
    turns?:Awaited<ReturnType<typeof steerableTurns>>; steerTaskIds?:string[] }
);

function canPreview(role?: string) {
  return role === 'owner' || role === 'admin' || role === 'member';
}

function previewError(error: unknown) {
  if (error instanceof ExpiredCommentPreview) return '原操作已过期。请重新预览草稿，再确认发送。';
  switch (error instanceof AuthError ? error.kind : 'protocol') {
    case 'forbidden': return '当前账号无权读取此预览。';
    case 'missing': return '服务找不到当前议题或预览接口。';
    case 'conflict': return '议题已更新，请核对后重新预览。';
    case 'network': return '手机无法连接服务。恢复网络后可重新预览。';
    case 'request': return '服务拒绝了这个目标。请检查工作流或父评论是否仍可用。';
    default: return '服务未返回可确认的预览。请稍后重试。';
  }
}

export type IssuePreviewScope = {
  workspace: Workspace; connection: WorkspaceConnection; userId: string; issue: Issue;
  agents?: Agent[]; invalidation: number; refreshIssue: () => Promise<Issue>;
  statusLabel: (key: string, name?: string) => string; onRetry: () => void;
};

function sameCommentPreview(a: Awaited<ReturnType<typeof previewComment>>, b: typeof a) {
  const agents = (value: typeof a) => value.agents.map(({ id, name }) => JSON.stringify([id, name])).sort();
  return a.blocked === b.blocked && JSON.stringify(agents(a)) === JSON.stringify(agents(b));
}

type IssuePreviewProps = {
  action: PreviewAction; scope: IssuePreviewScope; onClose: () => void; scopeUnavailable?: boolean;
  openerRef: RefObject<View | null>;
  verifyDiscussion?: () => Promise<DiscussionComment | undefined>;
  delivery?: CommentDelivery; attempts?: CommentAttempt[]; onDelivery?: (result: 'sent' | 'pending') => void;
  statusDelivery?: StatusDelivery; onStatusChanged?: () => void;
};

export function IssuePreview(props: IssuePreviewProps) {
  const { statusDelivery, action, scope } = props;
  if (action.kind === 'status' && statusDelivery && localStatusEnabled(statusDelivery)) {
    return <LocalStatusPreview key={statusDelivery.key} delivery={statusDelivery} scope={scope}
      onClose={props.onClose} openerRef={props.openerRef} onStatusChanged={props.onStatusChanged}
      unavailable={props.scopeUnavailable} />;
  }
  return <WorkflowPreview {...props} />;
}

function WorkflowPreview({ action, scope, onClose, scopeUnavailable = false, verifyDiscussion,
  delivery, attempts, onDelivery, openerRef, onStatusChanged }: IssuePreviewProps) {
  const { workspace, connection, userId, issue, agents, invalidation, refreshIssue, statusLabel } = scope;
  const { styles, colors } = useContext(ThemeContext);
  const local = usesLocalContract(delivery);
  const replyPreference=useCommentPreferences().reply;
  const canSend = local || !!delivery?.submit;
  const [status, setStatus] = useState('');
  const parentId = action.kind === 'comment' ? action.parentId : undefined;
  const draftScope = canSend && action.kind === 'comment' ? delivery : undefined;
  const draftVersion = useRef<string>(undefined);
  const editor = useRef<object | null>(null);
  const [draftState, setDraftState] = useState<'loading' | 'ready' | 'saving' | 'loadError' | 'saveError'>(
    draftScope ? 'loading' : 'ready');
  const [loadGeneration, reloadDraft] = useState(0);
  const [draft, setDraft] = useState('');
  const draftValue = useRef('');
  const [deliveryNotice, setDeliveryNotice] = useState('');
  const [focused, setFocused] = useState(false);
  const [pickReference,setPickReference] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<Preview>();
  const request = useRef<object | null>(null);
  const closeButton = useRef<View>(null);
  const inputStyle = useWorkspaceTextStyle([styles.input, styles.descriptionInput, focused && styles.inputFocused]);
  const loadOptions = useCallback(async () => {
    if (scopeUnavailable) return undefined;
    const member = await readPreviewMember(connection, workspace, userId);
    const parent = canPreview(member.role) ? await verifyDiscussion?.() : undefined;
    const statuses = action.kind === 'status' && canPreview(member.role)
      ? await listIssueStatuses(connection, workspace) : [];
    return { member, statuses, parent };
  }, [connection, workspace, userId, action.kind, scopeUnavailable, verifyDiscussion]);
  const options = useRead(loadOptions, 30_000, invalidation);
  const member = options.error ? undefined : options.data?.member;
  const statuses = options.data?.statuses.filter((item) => item.key !== issue.status) ?? [];
  const allowed = canPreview(member?.role);
  const confirmedLoss = isAccessError(options.error) || options.error === 'signedOut' || options.error === 'sessionChange';
  const accessLost = (!!member && !allowed) || (action.kind === 'status'
    ? !!options.error && !isRetryableReadError(options.error) : confirmedLoss);
  const paused = action.kind === 'comment' && (scopeUnavailable || (!!options.error && !accessLost));
  const parent = options.data?.parent;
  const parentContent = parent?.content;
  const parentSummary = useMemo(() => parentContent ? markdownSummary(readMarkdown(parentContent), 180) : '', [parentContent]);
  const draftPending = attempts?.some((attempt) =>
    !attempt.denied && sameCommentDraft(attempt, { content: draft, parentId: parentId ?? null }));
  const title = action.kind === 'status' ? '预览状态流转' : parentId ? '预览回复' : '预览评论';
  const stale = !!result && (result.revision !== issue.revision ||
    (result.kind === 'status' && !statuses.some((item) => item.key === result.target)));
  const draftReady = !draftScope || (draftState === 'ready' && !!attempts);
  const ready = allowed && !paused && !options.loading && issue.revision !== undefined && !busy &&
    (action.kind === 'status' ? statuses.some((item) => item.key === status)
      : draftReady && !!draft.trim() && (!parentId || parent?.id === parentId));

  useLayoutEffect(() => {
    if (!draftScope) return;
    const ticket = {};
    editor.current = ticket;
    setDraftState('loading');
    void readCommentDraft(draftScope, parentId ?? null).then((saved) => {
      if (editor.current !== ticket) return;
      updateDraft(saved?.content ?? '');
      draftVersion.current = saved?.version;
      setDraftState('ready');
    }, () => { if (editor.current === ticket) setDraftState('loadError'); });
    return () => { editor.current = null; };
  }, [draftScope, parentId, loadGeneration]);

  useLayoutEffect(() => () => { request.current = null; }, []);
  useLayoutEffect(() => {
    if (!allowed || paused) {
      request.current = null;
      setFocused(false);
      setBusy(false);
      setResult(undefined);
      setError('');
    }
    if (accessLost) {
      if (!draftScope) updateDraft('');
      setDeliveryNotice('');
      setStatus('');
    }
  }, [allowed, paused, accessLost, draftScope]);

  function updateDraft(value: string) {
    draftValue.current = value;
    setDraft(value);
  }

  function editDraft(text: string) {
    const content = text.replaceAll('\0', '');
    updateDraft(content);
    setResult(undefined);
    setError('');
    setDeliveryNotice('');
    if (!draftScope) return;
    const version = randomUUID();
    draftVersion.current = version;
    const ticket = editor.current;
    setDraftState('saving');
    void saveCommentDraft(draftScope, { content, parentId: parentId ?? null, version }).then(
      () => { if (editor.current === ticket && draftVersion.current === version) setDraftState('ready'); },
      () => { if (editor.current === ticket && draftVersion.current === version) setDraftState('saveError'); });
  }

  async function runPreview() {
    const revision = issue.revision;
    if (!ready || revision === undefined || request.current || (local && draftPending)) return;
    const ticket = {};
    request.current = ticket;
    setBusy(true);
    setResult(undefined);
    setError('');
    Keyboard.dismiss();
    async function verify() {
      if (request.current !== ticket) throw new AuthError('sessionChange');
      const current = await refreshIssue();
      if (request.current !== ticket) throw new AuthError('sessionChange');
      if (current.revision !== revision || current.status !== issue.status || current.projectId !== issue.projectId) {
        throw new AuthError('conflict');
      }
    }
    try {
      await verify();
      let checkedParent: DiscussionComment | undefined;
      if (parentId) {
        const checked = await options.refresh();
        if (request.current !== ticket || !checked || 'error' in checked || checked.data?.parent?.id !== parentId) return;
        checkedParent = checked.data.parent;
      }
      const data: Preview = action.kind === 'status'
        ? { kind: 'status', revision, target: status, value: await previewStatus(connection, workspace, issue, status) }
        : local && delivery
          ? { kind: 'comment', revision, target: '', content: draft, parentId: parentId ?? null,
            operation: await previewLocalComment(delivery, { content: draft, parentId: parentId ?? null }, revision),
            value: { agents: [], blocked: 0 } }
          : { kind: 'comment', revision, target: '', content: draft, parentId: parentId ?? null, parent: checkedParent,
            value: await previewComment(connection, workspace, issue.id, draft, parentId) };
      if(!local && canSend && data.kind==='comment' && data.value.agents.length) {
        try {
          data.turns=await steerableTurns(connection,workspace,issue.id,data.value.agents,checkedParent);
          data.steerTaskIds=data.turns.filter(t=>t.sameThread && replyPreference==='steer').map(t=>t.id);
        } catch { /* Older servers can still accept a normal follow-up comment. */ }
      }
      await verify();
      setResult(data);
    } catch (failure) {
      if (request.current === ticket) {
        setError(previewError(failure));
        if (action.kind === 'comment' && failure instanceof AuthError) {
          if (!draftScope && failure.kind === 'forbidden') updateDraft('');
          if (failure.kind === 'missing' || failure.kind === 'forbidden') scope.onRetry();
        }
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  async function confirmComment() {
    if (!delivery || !canSend || !attempts || draftPending || !ready || stale || result?.kind !== 'comment' || request.current ||
        result.content !== draftValue.current || result.parentId !== (parentId ?? null) || AppState.currentState !== 'active') return;
    const confirmed = result;
    const confirmedVersion = draftVersion.current;
    const ticket = {};
    request.current = ticket;
    const current = () => request.current === ticket && AppState.currentState === 'active';
    setBusy(true);
    setSending(true);
    setError('');
    async function verifyIssue() {
      const snapshot = await refreshIssue();
      if (!current()) throw new AuthError('sessionChange');
      if (snapshot.id !== delivery?.issueId || (snapshot.projectId ?? null) !== delivery.issueProjectId ||
          snapshot.revision !== confirmed.revision || snapshot.status !== issue.status) throw new AuthError('conflict');
    }
    try {
      const outcome = await sendComment(delivery, confirmed, randomUUID, async () => {
        await verifyIssue();
        if (local) return; // The plan is revalidated inside the service's write transaction.
        const member = await options.refresh();
        if (!current()) throw new AuthError('sessionChange');
        if (!member || 'error' in member) throw new AuthError(member && 'error' in member ? member.error : 'protocol');
        if (!canPreview(member.data?.member.role)) throw new AuthError('forbidden');
        if (parentId && member.data?.parent?.id !== parentId) throw new AuthError('missing');
        const currentParent = member.data?.parent;
        if (confirmed.parent && (currentParent?.content !== confirmed.parent.content ||
            currentParent.authorId !== confirmed.parent.authorId || currentParent.authorType !== confirmed.parent.authorType ||
            currentParent.parentId !== confirmed.parent.parentId)) {
          throw new AuthError('conflict');
        }
        const latest = await previewComment(connection, workspace, issue.id, confirmed.content, parentId);
        if (!sameCommentPreview(confirmed.value, latest)) throw new AuthError('conflict');
        if(confirmed.steerTaskIds?.length){
          const active=await steerableTurns(connection,workspace,issue.id,latest.agents,currentParent);
          if(!confirmed.steerTaskIds.every(id=>active.some(t=>t.id===id))) throw new AuthError('conflict');
        }
        await verifyIssue();
        await verifyCommentMember(delivery);
      }, current, { operation: confirmed.operation, revision: confirmed.revision, draftVersion: confirmedVersion });
      // Foreground is required before transmission. A verified response may
      // arrive while hidden, and still belongs to this mounted composer.
      if (request.current !== ticket) return;
      if (outcome.kind === 'sent') {
        await outcome.acknowledge();
        if (request.current !== ticket) return;
        if (draftValue.current === confirmed.content && draftVersion.current === confirmedVersion) updateDraft('');
        setResult((latest) => latest === confirmed ? undefined : latest);
        setDeliveryNotice('已核对服务端评论。');
      } else {
        setDeliveryNotice('发送结果待核对。请在讨论中查询回执。');
      }
      if (request.current === ticket) onDelivery?.(outcome.kind);
    } catch (failure) {
      if (current()) {
        setResult(undefined);
        const kind = failure instanceof AuthError ? failure.kind : 'protocol';
        setError(draftScope && kind === 'forbidden' ? '服务拒绝发送。当前账号没有评论权限，草稿已保留。' : kind === 'storage' ? '无法保存本机发送记录，请重新核对后再试。' :
          '发送前核对未通过。' + previewError(failure));
        if (local) onDelivery?.('pending');
        if (!draftScope && kind === 'forbidden') updateDraft('');
      }
    } finally {
      if (request.current === ticket) {
        request.current = null;
        setBusy(false);
      }
      setSending(false);
    }
  }

  function agentName(id: string) {
    return agents?.find((agent) => agent.id === id)?.name || id;
  }

  const closingDisabled = sending || draftState === 'saving';
  function close() {
    if (closingDisabled) return;
    request.current = null;
    Keyboard.dismiss();
    const opener = openerRef.current;
    onClose();
    if (opener?.isConnected) restoreScreenReaderFocus(opener);
  }

  const draftInput = <TextInput accessibilityLabel="评论内容" multiline maxLength={8000} value={draft}
    editable={!busy && draftState !== 'loading' && draftState !== 'loadError'}
    {...inputStyle} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} onChangeText={editDraft} />;
  return <Modal visible animationType="none" onShow={() => {
    if (closeButton.current) AccessibilityInfo.sendAccessibilityEvent(closeButton.current, 'focus');
  }} onRequestClose={() => {
    if (focused || Keyboard.isVisible()) Keyboard.dismiss();
    else close();
  }}>
    <SafeAreaView style={styles.root} accessibilityViewIsModal>
      <ScrollView contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled">
        <View style={styles.actions}><Button danger={draftState === 'saveError'} title={draftState === 'saveError' ? '放弃未保存的修改并关闭' : '关闭预览'} secondary disabled={closingDisabled} ref={closeButton} onPress={close} /></View>
        <Text accessibilityRole="header" style={styles.name}>{title}</Text>
        <Text style={styles.body}>{canSend
          ? local ? '先查看预览，再确认发送。' : '确认前会重新核对权限和预计唤起的智能体。服务按发送时的工作流执行。'
          : '此版本仅提供预览。'}</Text>
        {delivery && !canSend && <Text style={styles.body}>
          当前服务提交时无法保证成员权限。可查询已有发送记录的回执。
        </Text>}
        {options.loading && !options.data && <Text accessibilityLiveRegion="polite" style={styles.body}>正在核对访问权限…</Text>}
        {options.error && !paused && <ReadStatus {...options} label="预览权限" onRefresh={() => void options.refresh()} />}
        {paused && <>
          <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
            暂时无法核对访问权限。草稿已暂存，恢复后可继续预览。
          </Text>
          <Button title="重新核对访问" secondary onPress={scope.onRetry} />
        </>}
        {member && !allowed && <Text accessibilityRole="alert" style={styles.notice}>
          {member.role === 'guest' ? '访客可阅读获分享项目的讨论，此账号无法使用预览。' : '当前角色无法使用预览。'}
        </Text>}
        {delivery && member?.role === 'guest' && <Text style={styles.body}>
          访客回执不可用，Android 保留讨论只读。
        </Text>}
        {draftState === 'loadError' && <Button title="草稿读取失败，重新读取" secondary onPress={() => reloadDraft((n) => n + 1)} />}
        {draftState === 'saveError' && <Button title="草稿保存失败，重新保存" secondary onPress={() => editDraft(draft)} />}
        {local && !allowed && accessLost && !!draft && <View>
          <Text accessibilityRole="alert" style={styles.notice}>当前账号没有评论权限，草稿已保留。恢复权限后可重新预览。</Text>
          {draftInput}
          <Button title="重新核对权限" secondary onPress={() => void options.refresh()} />
        </View>}
        {allowed && !paused && <>
          {issue.revision === undefined && <Text style={styles.notice}>服务未提供议题修订号，无法核对预览。</Text>}
          {action.kind === 'status' ? <>
            <Text style={styles.label}>当前状态 {statusLabel(issue.status, issue.statusName)}</Text>
            {statuses.length === 0 && <Text style={styles.body}>暂无可预览的其他状态。</Text>}
            <View style={styles.actions}>
              {statuses.map((item) => <Button key={item.key} secondary disabled={busy}
                title={`${item.key === status ? '已选 · ' : ''}${statusLabel(item.key, item.name)}`}
                onPress={() => { setStatus(item.key); setResult(undefined); setError(''); }} />)}
            </View>
          </> : <>
            {parent && <View style={styles.rowDetails}>
              <Text style={styles.label}>回复给 {member?.names.get(parent.authorId) || agentName(parent.authorId) || parent.id}</Text>
              {!!parentSummary && <Text style={styles.body}>{parentSummary}</Text>}
            </View>}
            {draftInput}
            {!local && <Button title={pickReference ? '收起引用议题' : '引用其他议题'} secondary expanded={pickReference}
              disabled={busy || draftState === 'loading' || draftState === 'loadError'} onPress={() => setPickReference(!pickReference)} />}
            {!local && pickReference && <CollaborationIssuePicker scope={scope} exclude={scope.issue.id} disabled={busy}
              select={target => {
                const next = [draft.trimEnd(),issueReference(target)].filter(Boolean).join(' ');
                if (next.length > 8000) { setError('评论超过 8000 字符，请精简后插入引用。'); return; }
                editDraft(next);
                setPickReference(false);
              }}/>}
            {local && draftPending && <Text style={styles.notice}>此草稿已有待核对记录。请在讨论中按原编号核对。</Text>}
          </>}
          {deliveryNotice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{deliveryNotice}</Text>}
          <Button title={busy ? '正在读取预览…' : '查看预览'} secondary={!!result && !stale}
            disabled={!ready || (local && draftPending)} onPress={() => void runPreview()} />
          {(error || stale) && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
            {error || '议题已更新，请核对后重新预览。'}
          </Text>}
          {result && !stale && <View style={styles.detailSection} accessibilityLiveRegion="polite">
            {result.kind === 'status' ? <>
              <Text style={styles.label}>目标状态 {statusLabel(result.target, statuses.find((item) => item.key === result.target)?.name)}</Text>
              <Text style={styles.body}>{result.value.handler
                ? `接手者 ${result.value.handler.type === 'member'
                  ? member?.names.get(result.value.handler.id) || result.value.handler.id : agentName(result.value.handler.id)}`
                : '指派保持不变。'}</Text>
              <Text style={styles.body}>当前服务未在同一工作流快照中返回运行信息，预计运行暂不可用。</Text>
              {result.value.previousRuns > 0 && <Text style={styles.body}>原接手者有 {result.value.previousRuns} 条活动运行。</Text>}
              {onStatusChanged && <ConfirmStatusChange key={result.target + ':' + result.revision} scope={scope} issue={issue}
                target={result.target} handoff={result.value} disabled={!ready} onChanged={onStatusChanged} />}
            </> : <>
              <Text style={styles.label}>{result.value.agents.length ? '可能唤起的智能体' : '预计不会唤起智能体。'}</Text>
              {result.value.agents.map((agent) => <Text key={agent.id} style={styles.body}>{agent.name}</Text>)}
              {result.turns?.map(t=>{
                const selected=result.steerTaskIds?.includes(t.id);
                return <Button secondary key={t.id} disabled={busy || sending} title={t.name+' · '+(selected?'补充到当前运行':'当前运行结束后跟进')}
                  onPress={()=>setResult({...result,steerTaskIds:selected?result.steerTaskIds?.filter(id=>id!==t.id):[...(result.steerTaskIds??[]),t.id]})}/>;
              })}
              {result.value.blocked > 0 && <Text style={styles.body}>服务标记了 {result.value.blocked} 个受限的提及目标。</Text>}
              {canSend && (attempts && !draftPending
                ? <Button title={sending ? '正在发送…' : '确认发送'} disabled={!ready} onPress={() => void confirmComment()} />
                : <Text style={styles.body}>{draftPending ? '同一正文和父评论已有待核对记录。可在讨论中查询回执。'
                  : '正在核对本机发送记录。'}</Text>)}
            </>}
          </View>}
        </>}
      </ScrollView>
    </SafeAreaView>
  </Modal>;
}
