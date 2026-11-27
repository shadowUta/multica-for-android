import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { View, type HostInstance } from 'react-native';
import { AuthError } from './auth';
import { listComments, locateDiscussionComment, readReplyParent, type CommentCursor, type DiscussionComment, type DiscussionPage } from './comments';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssuePreview, type IssuePreviewScope } from './IssuePreview';
import { FocusIssueContentContext } from './IssueDetailScroll';
import { isAccessError, useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function IssueComments({ connection, workspace, issueId, invalidation, verifyProject, previewScope, previewView,
  scopeUnavailable, hideDiscussion, discussionAnchor }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; invalidation: number;
  verifyProject?: () => Promise<void>; previewScope?: IssuePreviewScope; previewView: object;
  scopeUnavailable: boolean; hideDiscussion: boolean; discussionAnchor?: string;
}) {
  const { styles } = useContext(ThemeContext);
  const focusContent = useContext(FocusIssueContentContext);
  const [manualPages, setPages] = useState<CommentCursor[]>();
  const [visible, setVisible] = useState(20);
  const [allDiscussions, setAllDiscussions] = useState(false);
  const [compose, setCompose] = useState<{ view: object; parent?: DiscussionComment }>();
  const activeCompose = useRef<typeof compose>(undefined);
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
  const next = snapshot.data?.next;
  const target = thread && comments?.find((comment) => comment.id === thread);
  const targetNode = useRef<HostInstance>(null);
  const setTargetNode = useCallback((node: HostInstance | null) => { targetNode.current = node; }, []);
  const focusedTarget = useRef('');
  const focusTarget = useCallback(() => {
    const node = targetNode.current;
    if (!thread || !node || focusedTarget.current === thread) return;
    requestAnimationFrame(() => {
      if (targetNode.current === node && focusedTarget.current !== thread && focusContent(node)) {
        focusedTarget.current = thread;
      }
    });
  }, [thread, focusContent]);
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
  const discussionDenied = isAccessError(snapshot.error) || snapshot.error === 'signedOut' || snapshot.error === 'sessionChange';
  const showPreview = !!previewScope && !discussionDenied && compose?.view === previewView && !listedParent?.deleted;
  useLayoutEffect(() => {
    activeCompose.current = showPreview ? compose : undefined;
    if (compose && !showPreview) setCompose(undefined);
    return () => { activeCompose.current = undefined; };
  }, [compose, showPreview]);
  return <>
    {showPreview && previewScope && (
      <IssuePreview key={anchor?.id ?? ''} action={{ kind: 'comment', parentId: anchor?.id }} scope={previewScope}
        onClose={() => setCompose(undefined)}
        scopeUnavailable={scopeUnavailable || !!snapshot.error} verifyDiscussion={verifyDiscussion} />
    )}
    {!hideDiscussion && <View style={styles.detailSection}>
      <Text accessibilityRole="header" style={styles.name}>{thread ? '通知关联的讨论' : '讨论'}</Text>
      <ReadStatus {...snapshot} label="讨论" onRefresh={() => void snapshot.refresh()} />
      {thread && (isAccessError(snapshot.error) || (target && target.deleted)) && <Text accessibilityRole="alert" style={styles.notice}>
        通知指向的评论已删除，或当前账号无权查看。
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
        <Button title="预览评论" secondary onPress={() => setCompose({ view: previewView })} />
      </View>}
      {comments?.length === 0 && <Text style={styles.body}>
        {cursor ? '没有更早的讨论。' : '暂无评论。'}
      </Text>}
      {comments?.slice(0, visible).map((comment) => (
        <View key={comment.id} style={styles.rowDetails}>
          <Text style={styles.rowCaption}>
            {comment.id === thread ? '通知指向的评论 · ' : ''}
            {comment.parentId ? '回复 · ' : ''}
            {comment.deleted ? '已删除的评论' :
              [comment.authorType === 'agent' ? '智能体' : '作者', comment.authorId, comment.createdAt]
                .filter(Boolean).join(' · ')}
          </Text>
          {!comment.deleted && <Text selectable style={styles.body}
            ref={comment.id === thread ? setTargetNode : undefined}
            onLayout={comment.id === thread ? focusTarget : undefined}>{comment.content}</Text>}
          {!comment.deleted && canPreview && <View style={styles.actions}>
            <Button title="预览回复" accessibilityLabel={`预览回复 · ${comment.content.trim().slice(0, 80) || comment.id}`}
              secondary onPress={() => setCompose({ view: previewView, parent: comment })} />
          </View>}
        </View>
      ))}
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
