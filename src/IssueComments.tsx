import { useCallback, useContext, useLayoutEffect, useState } from 'react';
import { View } from 'react-native';
import { AuthError } from './auth';
import { listComments, type CommentCursor } from './comments';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssuePreview, type IssuePreviewScope } from './IssuePreview';
import { isRetryableReadError, useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function IssueComments({ connection, workspace, issueId, invalidation, verifyProject, previewScope, previewView,
  scopeUnavailable, hideDiscussion }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; invalidation: number;
  verifyProject?: () => Promise<void>; previewScope?: IssuePreviewScope; previewView: object;
  scopeUnavailable: boolean; hideDiscussion: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const [pages, setPages] = useState<CommentCursor[]>([]);
  const [visible, setVisible] = useState(20);
  const [compose, setCompose] = useState<{ view: object; parentId?: string }>();
  const cursor = pages.at(-1);
  const read = useCallback(() => listComments(connection, workspace, issueId, cursor),
    [connection, workspace, issueId, cursor]);
  const snapshot = useRead(read, 60_000, invalidation, verifyProject);
  const comments = snapshot.data?.comments;
  const next = snapshot.data?.next;
  const parentId = compose?.parentId;
  const parent = parentId ? comments?.find((comment) => comment.id === parentId && !comment.deleted) : undefined;
  const refreshDiscussion = snapshot.refresh;
  const verifyDiscussion = useCallback(async () => {
    const result = await refreshDiscussion();
    if (!result) throw new AuthError('sessionChange');
    if ('error' in result) throw new AuthError(result.error);
    if (parentId && !result.data.comments.some((comment) => comment.id === parentId && !comment.deleted)) {
      throw new AuthError('missing');
    }
  }, [refreshDiscussion, parentId]);
  const canPreview = !!previewScope && !!comments && !snapshot.error && !scopeUnavailable;
  const showPreview = !!previewScope && !!comments && (!snapshot.error || isRetryableReadError(snapshot.error)) &&
    compose?.view === previewView && (!compose.parentId || !!parent);
  useLayoutEffect(() => {
    if (compose && !showPreview) setCompose(undefined);
  }, [compose, showPreview]);
  return <>
    {showPreview && previewScope && (
      <IssuePreview action={{ kind: 'comment', parent }} scope={previewScope} onClose={() => setCompose(undefined)}
        scopeUnavailable={scopeUnavailable || !!snapshot.error} verifyDiscussion={verifyDiscussion} />
    )}
    {!hideDiscussion && <View style={styles.detailSection}>
      <Text accessibilityRole="header" style={styles.name}>讨论</Text>
      <ReadStatus {...snapshot} label="讨论" onRefresh={() => void snapshot.refresh()} />
      {canPreview && <View style={styles.actions}>
        <Button title="预览评论" secondary onPress={() => setCompose({ view: previewView })} />
      </View>}
      {comments?.length === 0 && <Text style={styles.body}>
        {cursor ? '没有更早的讨论。' : '暂无评论。'}
      </Text>}
      {comments?.slice(0, visible).map((comment) => (
        <View key={comment.id} style={styles.rowDetails}>
          <Text style={styles.rowCaption}>
            {comment.parentId ? '回复 · ' : ''}
            {comment.deleted ? '已删除的评论' :
              [comment.authorType === 'agent' ? '智能体' : '作者', comment.authorId, comment.createdAt]
                .filter(Boolean).join(' · ')}
          </Text>
          {!comment.deleted && <Text selectable style={styles.body}>{comment.content}</Text>}
          {!comment.deleted && canPreview && <View style={styles.actions}>
            <Button title="预览回复" accessibilityLabel={`预览回复 · ${comment.content.trim().slice(0, 80) || comment.id}`}
              secondary onPress={() => setCompose({ view: previewView, parentId: comment.id })} />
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
