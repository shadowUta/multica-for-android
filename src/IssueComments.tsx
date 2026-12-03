import { ReadingBody } from './ReadingBody';
import { MessageMetadata } from './MessageMetadata';
import Reply from 'lucide-react-native/icons/reply';
import { CommentAttachments } from './CommentAttachmentImages';
import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, View, type HostInstance } from 'react-native';
import { AuthError } from './auth';
import { ChangedCommentPreview, ExpiredCommentPreview, readCommentAttempts, recoverComment, usesLocalContract, verifyCommentMember, type CommentDelivery } from './commentDelivery';
import { listComments, locateDiscussionComment, readReplyParent, type CommentCursor, type DiscussionComment, type DiscussionPage } from './comments';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssuePreview, type IssuePreviewScope } from './IssuePreview';
import { FocusIssueContentContext } from './IssueDetailScroll';
import { CommentCollaboration } from './CommentCollaboration';
import type { IssueDraftStorage } from './IssueEditor';
import { CommentIssueLinks } from './CommentIssueLinks';
import { isAccessError, useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function IssueComments({ connection, workspace, issueId, invalidation, verifyProject, previewScope, previewView,
  scopeUnavailable, hideDiscussion, discussionAnchor, fileSource, notificationFocus, delivery, actionStorage, onOpenIssue }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; invalidation: number;
  verifyProject?: () => Promise<void>; previewScope?: IssuePreviewScope; previewView: object;
  scopeUnavailable: boolean; hideDiscussion: boolean; discussionAnchor?: string; fileSource?: boolean;
  notificationFocus: { pending: boolean };
  delivery?: CommentDelivery;
  actionStorage?: IssueDraftStorage;
  onOpenIssue?:(id:string,projectId:string|null)=>void;
}) {
  const { styles } = useContext(ThemeContext);
  const focusContent = useContext(FocusIssueContentContext);
  const [manualPages, setPages] = useState<CommentCursor[]>();
  const [visible, setVisible] = useState(20);
  const [allDiscussions, setAllDiscussions] = useState(false);
  const [compose, setCompose] = useState<{ view: object; parent?: DiscussionComment }>();
  const activeCompose = useRef<typeof compose>(undefined);
  const previewOpener = useRef<View>(null);
  const thread = allDiscussions ? undefined : discussionAnchor;
  const lookup = useMemo(() => ({ thread, path: [] as CommentCursor[] }), [connection, workspace, issueId, thread]);
  const activeLookup = useRef<typeof lookup>(undefined);
  useLayoutEffect(() => {
    activeLookup.current = lookup;
    return () => { activeLookup.current = undefined; };
  }, [lookup]);
  const read = useCallback(async (): Promise<DiscussionPage> => {
    if (!thread || manualPages) return listComments(connection, workspace, issueId, manualPages?.at(-1), thread);
    return locateDiscussionComment(connection, workspace, issueId, thread, lookup.path, () => {
      if (activeLookup.current !== lookup) throw new AuthError('sessionChange');
    });
  }, [connection, workspace, issueId, manualPages, thread, lookup]);
  const snapshot = useRead(read, 60_000, invalidation, verifyProject);
  const pages = manualPages ?? snapshot.data?.lookupPath ?? [];
  const cursor = pages.at(-1);
  const comments = snapshot.data?.comments;
  const commentsById = useMemo(() => new Map(comments?.map(comment => [comment.id, comment])), [comments]);
  function authorName(comment: DiscussionComment) {
    if (comment.authorType === 'agent') {
      const name = previewScope?.agents?.find(agent => agent.id === comment.authorId)?.name || comment.authorId;
      return name ? '智能体 · ' + name : '智能体';
    }
    if (comment.authorId && comment.authorId === previewScope?.userId) return '你';
    return comment.authorId || '作者';
  }
  const next = snapshot.data?.next;
  const target = thread && comments?.find((comment) => comment.id === thread);
  const targetNode = useRef<HostInstance>(null);
  const setTargetNode = useCallback((node: HostInstance | null) => { targetNode.current = node; }, []);
  const focusTarget = useCallback(() => {
    const node = targetNode.current;
    if (!thread || !node || !notificationFocus.pending) return;
    requestAnimationFrame(() => {
      if (targetNode.current === node && notificationFocus.pending && focusContent(node)) {
        notificationFocus.pending = false;
      }
    });
  }, [thread, notificationFocus, focusContent]);
  useLayoutEffect(() => {
    const path = snapshot.data?.lookupPath;
    if (path && !snapshot.data?.lookupLimit) lookup.path = path;
  }, [snapshot.data, lookup]);
  const anchor = compose?.parent;
  const listedParent = anchor && comments?.find((comment) => comment.id === anchor.id);
  const parentOutsidePage = !!anchor && !listedParent;
  const refreshDiscussion = snapshot.refresh;
  const refreshIssue = previewScope?.refreshIssue;
  const expectedProject = previewScope?.issue.projectId;
  const verifyDiscussion = useCallback(async () => {
    const checkCompose = () => {
      if (!compose || activeCompose.current !== compose) throw new AuthError('sessionChange');
    };
    checkCompose();
    const result = await refreshDiscussion();
    checkCompose();
    if (!result) throw new AuthError('protocol');
    if ('error' in result) throw new AuthError(result.error);
    if (!anchor) return undefined;
    const parent = result.data.comments.find((comment) => comment.id === anchor.id);
    if (parent) {
      if (parent.deleted) throw new AuthError('missing');
      return parent;
    }
    const found = await readReplyParent(connection, workspace, issueId, anchor, checkCompose);
    checkCompose();
    const issue = await refreshIssue?.();
    checkCompose();
    if (!issue) throw new AuthError('protocol');
    if (issue.id !== issueId || issue.projectId !== expectedProject) throw new AuthError('missing');
    return found;
    // A change in page membership invalidates the previous parent check.
  }, [compose, anchor, parentOutsidePage, connection, workspace, issueId, refreshDiscussion, refreshIssue, expectedProject]);
  const canPreview = !!previewScope && !!comments && !snapshot.error && !scopeUnavailable;
  const canSend = !!delivery?.submit || usesLocalContract(delivery);
  const replyLabel = canSend ? '回复' : '预览回复';
  const discussionDenied = isAccessError(snapshot.error) || snapshot.error === 'signedOut' || snapshot.error === 'sessionChange';
  const receiptEnabled = !!delivery && canPreview && !hideDiscussion;
  const loadPending = useCallback(async () => {
    if (!delivery) return [];
    const attempts = await readCommentAttempts(delivery);
    // The local entries are this account's own drafts. Recovery checks live membership before requesting a receipt.
    if (attempts.length && !usesLocalContract(delivery)) await verifyCommentMember(delivery);
    return attempts;
  }, [delivery]);
  const pending = useRead(loadPending, 30_000, invalidation, undefined, receiptEnabled);
  const pendingAttempts = receiptEnabled && !pending.error ? pending.data : undefined;
  const [notice, setNotice] = useState<{ view: object; text: string }>();
  const [checking, setChecking] = useState(false);
  const recovery = useRef<object | null>(null);
  const deliveryView = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    deliveryView.current = receiptEnabled ? previewView : undefined;
    setChecking(false);
    return () => { deliveryView.current = undefined; recovery.current = null; };
  }, [delivery, previewView, receiptEnabled]);

  function sent() {
    setNotice({ view: previewView, text: '已核对服务端评论。' });
    setAllDiscussions(true);
    setPages([]);
    setVisible(20);
    void refreshDiscussion();
    previewScope?.onRetry();
  }

  async function checkReceipt(key: string, action: 'receipt' | 'confirm' = 'receipt') {
    if (!delivery || !refreshIssue || recovery.current || activeCompose.current ||
        !pendingAttempts?.some((attempt) => attempt.key === key)) return;
    const ticket = {};
    recovery.current = ticket;
    const current = () => deliveryView.current === previewView && recovery.current === ticket &&
      AppState.currentState === 'active';
    setChecking(true);
    setNotice(undefined);
    try {
      const outcome = await recoverComment(delivery, key, async () => {
        const currentIssue = await refreshIssue();
        if (currentIssue.id !== issueId || (currentIssue.projectId ?? null) !== delivery.issueProjectId) {
          throw new AuthError('sessionChange');
        }
      }, current, action);
      if (outcome && current()) {
        sent();
        await outcome.acknowledge();
      }
    } catch (error) {
      if (current()) {
        const kind = error instanceof AuthError ? error.kind : 'protocol';
        const text = error instanceof ChangedCommentPreview ? '议题已更新。可打开草稿重新预览，再确认发送。' :
          error instanceof ExpiredCommentPreview ? '原操作已过期。可打开草稿重新预览，再确认发送。' :
          action === 'confirm' ? '再次确认未取得可核对的结果。原草稿和发送记录已保留。' : kind === 'missing' ? '服务没有可读回执，可能已过期。发送结果仍无法确认。' :
          kind === 'forbidden' ? '当前权限无法读取回执。发送结果仍无法确认。' :
          '暂时无法核对回执。发送结果仍无法确认。';
        setNotice({ view: previewView, text });
      }
    } finally {
      if (recovery.current === ticket) {
        recovery.current = null;
        setChecking(false);
      }
      void pending.refresh();
    }
  }

  const showPreview = !!previewScope && !discussionDenied && compose?.view === previewView && !listedParent?.deleted;
  useLayoutEffect(() => {
    activeCompose.current = showPreview ? compose : undefined;
    if (compose && !showPreview) setCompose(undefined);
    return () => { activeCompose.current = undefined; };
  }, [compose, showPreview]);
  return <>
    {showPreview && previewScope && (
      <IssuePreview key={anchor?.id ?? ''} action={{ kind: 'comment', parentId: anchor?.id }} scope={previewScope}
        openerRef={previewOpener} onClose={() => setCompose(undefined)}
        scopeUnavailable={scopeUnavailable || !!snapshot.error} verifyDiscussion={verifyDiscussion}
        delivery={delivery} attempts={pendingAttempts}
        onDelivery={(result) => {
          if (result === 'sent') sent();
          void pending.refresh();
        }} />
    )}
    {!hideDiscussion && <View style={styles.detailSection}>
      <ReadStatus {...snapshot} heading={thread ? (fileSource ? '交付文件的来源讨论' : '通知关联的讨论') : '讨论'} label="讨论" onRefresh={() => void snapshot.refresh()} />
      {receiptEnabled && notice?.view === previewView && <Text accessibilityLiveRegion="polite" style={styles.notice}>
        {notice.text}
      </Text>}
      {!!pendingAttempts?.length && <View style={styles.actions}>
        <Text accessibilityLiveRegion="polite" style={styles.notice}>
          {pendingAttempts.length === 1 ? '有一条评论发送结果待核对。核对仅查询回执。' : '有多条评论发送结果待核对。核对仅查询回执。'}
        </Text>
        {pendingAttempts.map((attempt, index) => <View key={attempt.key} style={styles.rowDetails}>
          <Text style={styles.body}>
            {attempt.parentId ? '回复' : '评论'} · {attempt.content.trim().slice(0, 80)}{usesLocalContract(delivery) && attempt.parentId ? ' · 父评论 ' + attempt.parentId : ''}
          </Text>
          <Button title={checking ? '正在核对回执…' :
            pendingAttempts.length === 1 ? '核对评论回执' : `核对评论回执 ${index + 1}`}
            secondary disabled={checking} onPress={() => void checkReceipt(attempt.key)} />
          {usesLocalContract(delivery) && <Button title="再次确认原操作" secondary disabled={checking}
            onPress={() => void checkReceipt(attempt.key, 'confirm')} />}
        </View>)}
      </View>}
      {receiptEnabled && pending.error && <Text accessibilityLiveRegion="polite" style={styles.notice}>
        当前无法读取评论发送记录或核对权限。
      </Text>}
      {thread && (isAccessError(snapshot.error) || (target && target.deleted)) && <Text accessibilityRole="alert" style={styles.notice}>
        {fileSource ? '来源评论已删除，或当前账号无权查看。' : '通知指向的评论已删除，或当前账号无权查看。'}
      </Text>}
      {thread && snapshot.data?.lookupLimit && <Text accessibilityRole="alert" style={styles.notice}>
        讨论较长，自动查找已到上限。可继续查看更早的讨论。
      </Text>}
      {thread && <Button title="查看全部讨论" secondary onPress={() => {
        setCompose(undefined);
        setPages([]);
        setVisible(20);
        setAllDiscussions(true);
      }} />}
      {canPreview && <View style={styles.actions}>
        <Button title={canSend ? '写评论' : '预览评论'} secondary disabled={checking} ref={anchor ? undefined : previewOpener}
          onPress={() => { if (!recovery.current) setCompose({ view: previewView }); }} />
      </View>}
      {comments?.length === 0 && <Text style={styles.body}>
        {cursor ? '没有更早的讨论。' : '暂无评论。'}
      </Text>}
      {comments?.slice(0, visible).map((comment) => {
        const parent = commentsById.get(comment.parentId);
        let relation = comment.parentId ? '回复' : undefined;
        if (parent) relation = parent.deleted ? '回复已删除的评论' : '回复给 ' + authorName(parent);
        return <View key={comment.id} style={[styles.discussionEntry, !!comment.parentId && styles.replyEntry]}>
          {comment.id === thread && <Text style={styles.rowCaption}>{fileSource ? '交付文件的来源评论' : '通知指向的评论'}</Text>}
          {comment.deleted ? <Text style={styles.rowCaption}>已删除的评论</Text> :
            <MessageMetadata author={authorName(comment)} relation={relation} createdAt={comment.createdAt} />}
          {!comment.deleted && <ReadingBody source={comment.content} item={`comment:${issueId}:${comment.id}`}
            label={comment.parentId ? '回复' : '评论'} target={comment.id === thread}
            anchorRef={comment.id === thread ? setTargetNode : undefined}
            onLayout={comment.id === thread ? focusTarget : undefined}
            renderFooterAction={canPreview ? (summary) => <Button title={replyLabel} icon={Reply} secondary disabled={checking}
              ref={anchor?.id === comment.id ? previewOpener : undefined}
              accessibilityLabel={`${replyLabel} · ${summary || (comment.parentId ? '回复 ' : '评论 ') + comment.id}`}
              onPress={() => { if (!recovery.current) setCompose({ view: previewView, parent: comment }); }} /> : undefined} />}
          {!scopeUnavailable && !hideDiscussion && !snapshot.error && !!comment.files?.length && <CommentAttachments comment={comment} issueId={issueId}
            workspace={workspace} connection={connection} verifyProject={verifyProject}/>}
          {!comment.deleted && onOpenIssue && canPreview && previewScope && <CommentIssueLinks scope={previewScope}
            content={comment.content} open={onOpenIssue} />}
          {!comment.deleted && actionStorage && canPreview && previewScope && !usesLocalContract(delivery) &&
            <CommentCollaboration comment={comment} scope={{connection,workspace,userId:previewScope.userId,issueId,
              projectId:previewScope.issue.projectId ?? null}} storage={actionStorage} invalidation={invalidation}
              changed={() => { void refreshDiscussion(); previewScope.onRetry(); }} />}
        </View>;
      })}
      {!!comments && comments.length > visible && <Button title="显示本页更多评论" secondary
        onPress={() => setVisible(visible + 20)} />}
      {(cursor || next) && <View style={styles.actions}>
        {cursor && <Button title="较新的讨论" secondary disabled={snapshot.loading} onPress={() => {
          setPages(pages.slice(0, -1));
          setVisible(20);
        }} />}
        {next && <Button title="更早的讨论" secondary disabled={snapshot.loading || !!snapshot.error} onPress={() => {
          setPages([...pages, next]);
          setVisible(20);
        }} />}
      </View>}
    </View>}
  </>;
}
