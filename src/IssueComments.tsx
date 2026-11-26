import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { listComments, type CommentCursor } from './comments';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function IssueComments({ connection, workspace, issueId, invalidation, verifyProject }: {
  connection: WorkspaceConnection; workspace: Workspace; issueId: string; invalidation: number;
  verifyProject?: () => Promise<void>;
}) {
  const { styles } = useContext(ThemeContext);
  const [pages, setPages] = useState<CommentCursor[]>([]);
  const [visible, setVisible] = useState(20);
  const cursor = pages.at(-1);
  const read = useCallback(() => listComments(connection, workspace, issueId, cursor),
    [connection, workspace, issueId, cursor]);
  const snapshot = useRead(read, 60_000, invalidation, verifyProject);
  const comments = snapshot.data?.comments;
  const next = snapshot.data?.next;
  return (
    <View style={styles.detailSection}>
      <Text accessibilityRole="header" style={styles.name}>讨论</Text>
      <ReadStatus {...snapshot} label="讨论" onRefresh={() => void snapshot.refresh()} />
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
    </View>
  );
}
