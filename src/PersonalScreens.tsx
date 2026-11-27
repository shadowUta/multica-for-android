import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssueDetailScroll } from './IssueDetailScroll';
import {
  inboxLimit, listChatSessions, markNotificationRead, readChatPage, readInbox, type ChatCursor, type InboxNotification,
} from './personal';
import { isAccessError, isRetryableReadError, useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

type Scope = {
  connection: WorkspaceConnection; workspace: Workspace; userId: string; invalidation: number; fontScale: number;
};
const listPageSize = 20;

function PageButtons({ page, next, loading, onPage }: {
  page: number; next: boolean; loading: boolean; onPage: (page: number) => void;
}) {
  const { styles } = useContext(ThemeContext);
  if (!page && !next) return null;
  return <View style={styles.actions}>
    <Text style={styles.rowCaption}>第 {page + 1} 页</Text>
    {page > 0 && <Button title="上一页" secondary onPress={() => onPage(page - 1)} />}
    {next && <Button title="下一页" secondary disabled={loading} onPress={() => onPage(page + 1)} />}
  </View>;
}

export function InboxScreen({ connection, workspace, userId, invalidation, fontScale, visible, onIssue }: Scope & {
  visible: boolean; onIssue: (notification: InboxNotification) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => readInbox(connection, workspace, userId), [connection, workspace, userId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState('');
  const [confirm, setConfirm] = useState('');
  const [writing, setWriting] = useState(false);
  const [receipt, setReceipt] = useState<{ id: string; message: string }>();
  const scope = useRef<typeof read>(undefined);
  const pending = useRef(false);
  const scroll = useRef<IssueDetailScroll>(null);
  const listOffset = useRef(0);
  const { refresh, revoke } = snapshot;

  useLayoutEffect(() => {
    scope.current = read;
    pending.current = false;
    return () => { scope.current = undefined; };
  }, [read]);

  const all = snapshot.data?.notifications;
  const index = Math.min(page, Math.max(0, Math.ceil((all?.length ?? 0) / listPageSize) - 1));
  const items = all?.slice(index * listPageSize, (index + 1) * listPageSize);
  const candidate = items?.find((item) => item.id === confirm && !item.issueId && !item.read);
  useLayoutEffect(() => {
    if (snapshot.error || (confirm && !candidate)) setConfirm('');
    if (all && index !== page) {
      setPage(index);
      listOffset.current = 0;
      scroll.current?.scrollToTop();
    }
  }, [snapshot.error, confirm, candidate, all, index, page]);

  async function mark() {
    if (!candidate || pending.current || scope.current !== read || snapshot.loading || snapshot.error) return;
    pending.current = true;
    setWriting(true);
    setConfirm('');
    setReceipt(undefined);
    try {
      const changed = await markNotificationRead(connection, workspace, userId, candidate);
      if (scope.current !== read) return;
      const reread = await refresh();
      if (scope.current !== read || !reread || (('error' in reread) && !isRetryableReadError(reread.error))) return;
      setReceipt({ id: candidate.id, message: `服务端已确认，更新了 ${changed} 条通知。` });
    } catch (cause) {
      if (scope.current !== read) return;
      const kind = cause instanceof AuthError ? cause.kind : 'protocol';
      if (isAccessError(kind)) revoke(kind);
      const reread = await refresh();
      if (scope.current !== read || !reread) return;
      const current = 'data' in reread && reread.data.notifications.find((item) => item.id === candidate.id);
      setReceipt({ id: candidate.id, message: isAccessError(kind) ? '服务端拒绝了标记已读。' :
        current && current.read ? '重新读取后已确认这条通知为已读。' :
          '未能确认标记结果。刷新后可核对当前状态。' });
    } finally {
      if (scope.current === read) {
        pending.current = false;
        setWriting(false);
      }
    }
  }

  if (!visible) return null;
  return <IssueDetailScroll ref={scroll} issueId="inbox" runId="" fontScale={fontScale}
    returnOffset={listOffset.current} style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    <ReadStatus {...snapshot} label="收件箱" onRefresh={() => void refresh()} />
    {snapshot.data && <Text accessibilityLiveRegion="polite" style={styles.body}>服务端未读 {snapshot.data.unread} 条</Text>}
    {all?.length === 0 && <Text style={styles.body}>收件箱暂无通知。</Text>}
    {items?.map((item) => {
      const active = expanded === item.id;
      return <View key={item.id} style={styles.form}>
        <Pressable accessibilityRole="button" accessibilityState={item.issueId ? { disabled: !!snapshot.error || writing } :
          { expanded: active, disabled: writing }} disabled={writing || (!!item.issueId && !!snapshot.error)}
          style={({ pressed }) => [styles.listRow, pressed && styles.pressed]} onPress={() => {
            if (item.issueId) {
              listOffset.current = scroll.current?.getOffset() ?? 0;
              onIssue(item);
            } else {
              setExpanded(active ? '' : item.id);
              setConfirm('');
            }
          }}>
          <Text style={styles.rowTitle}>{item.title}</Text>
          <Text style={styles.rowCaption}>{item.read ? '已读' : '未读'}{item.identifier ? ' · ' + item.identifier : ''}</Text>
          <Text style={styles.rowCaption}>{displayTime(item.createdAt)}</Text>
        </Pressable>
        {active && !!item.body && <Text selectable style={styles.body}>{item.body}</Text>}
        {active && !item.read && confirm !== item.id && <Button title="标记此通知为已读" secondary
          disabled={snapshot.loading || !!snapshot.error || writing} onPress={() => setConfirm(item.id)} />}
        {active && confirm === item.id && <View style={styles.actions}>
          <Button title="确认标记已读" disabled={snapshot.loading || !!snapshot.error || writing} onPress={() => void mark()} />
          <Button title="取消" secondary onPress={() => setConfirm('')} />
        </View>}
        {active && receipt?.id === item.id && <Text accessibilityLiveRegion="polite" style={styles.body}>{receipt.message}</Text>}
      </View>;
    })}
    <PageButtons page={index} next={!!all && (index + 1) * listPageSize < all.length}
      loading={snapshot.loading || !!snapshot.error || writing} onPage={(value) => {
        setPage(value);
        setExpanded('');
        setConfirm('');
        listOffset.current = 0;
        scroll.current?.scrollToTop();
      }} />
    {all?.length === inboxLimit && <Text style={styles.rowCaption}>已显示服务端提供的活动通知。</Text>}
  </IssueDetailScroll>;
}

export function ChatScreen({ connection, workspace, userId, invalidation, fontScale, sessionId, onOpen }: Scope & {
  sessionId: string; onOpen: (id: string) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => listChatSessions(connection, workspace, userId), [connection, workspace, userId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const scroll = useRef<IssueDetailScroll>(null);
  const listOffset = useRef(0);
  const [page, setPage] = useState(0);
  const all = snapshot.data;
  const index = Math.min(page, Math.max(0, Math.ceil((all?.length ?? 0) / listPageSize) - 1));
  useLayoutEffect(() => {
    if (all && page !== index) {
      setPage(index);
      listOffset.current = 0;
      scroll.current?.scrollToTop();
    }
  }, [all, index, page]);

  if (sessionId) return <ChatHistory key={sessionId} sessionId={sessionId} connection={connection} workspace={workspace}
    userId={userId} invalidation={invalidation} />;
  return <IssueDetailScroll ref={scroll} issueId="chat" runId="" fontScale={fontScale} returnOffset={listOffset.current}
    style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    <ReadStatus {...snapshot} label="会话" onRefresh={() => void snapshot.refresh()} />
    {all?.length === 0 && <Text style={styles.body}>当前账号暂无可见会话。</Text>}
    {all?.slice(index * listPageSize, (index + 1) * listPageSize).map((item) => (
      <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ disabled: !!snapshot.error }}
        disabled={!!snapshot.error} style={({ pressed }) => [styles.listRow, pressed && styles.pressed]}
        onPress={() => { listOffset.current = scroll.current?.getOffset() ?? 0; onOpen(item.id); }}>
        <Text style={styles.rowTitle}>{item.title}</Text>
        <Text style={styles.rowCaption}>{displayTime(item.updatedAt)}{item.unread > 0 ? ` · 未读 ${item.unread} 条` : ''}</Text>
      </Pressable>
    ))}
    <PageButtons page={index} next={!!all && (index + 1) * listPageSize < all.length}
      loading={snapshot.loading || !!snapshot.error} onPage={(value) => {
        setPage(value);
        listOffset.current = 0;
        scroll.current?.scrollToTop();
      }} />
  </IssueDetailScroll>;
}

function displayTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : value;
}

function ChatHistory({ connection, workspace, userId, invalidation, sessionId }: Omit<Scope, 'fontScale'> & {
  sessionId: string;
}) {
  const { styles } = useContext(ThemeContext);
  const scroll = useRef<ScrollView>(null);
  const [pages, setPages] = useState<ChatCursor[]>([]);
  const cursor = pages.at(-1);
  const read = useCallback(() => readChatPage(connection, workspace, userId, sessionId, cursor),
    [connection, workspace, userId, sessionId, cursor]);
  const snapshot = useRead(read, 20_000, invalidation);
  const { data } = snapshot;
  const next = data?.next;
  const canGoOlder = next && !pages.some((page) => page.id === next.id);
  function changePage(value: ChatCursor[]) {
    scroll.current?.scrollTo({ y: 0, animated: false });
    setPages(value);
  }
  return <ScrollView ref={scroll} style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    {data && <Text accessibilityRole="header" style={styles.detailTitle}>{data.session.title}</Text>}
    <ReadStatus {...snapshot} label="消息" onRefresh={() => void snapshot.refresh()} />
    {data && <Text style={styles.rowCaption}>聊天发送暂不可用。</Text>}
    {data?.messages.length === 0 && <Text style={styles.body}>{cursor ? '这一页暂无消息。' : '此会话暂无消息。'}</Text>}
    {(pages.length > 0 || canGoOlder) && <View style={styles.actions}>
      {canGoOlder && <Button title="更早的消息" secondary disabled={snapshot.loading || !!snapshot.error}
        onPress={() => changePage([...pages, next])} />}
      {pages.length > 0 && <Button title="较新的消息" secondary onPress={() => changePage(pages.slice(0, -1))} />}
    </View>}
    {data?.messages.map((message) => <View key={message.id} style={styles.listRow}>
      <Text style={styles.rowCaption}>{message.role === 'user' ? '用户' : message.role === 'assistant' ? '智能体' : message.role}
        {' · '}{displayTime(message.createdAt)}</Text>
      <Text selectable style={styles.body}>{message.kind === 'wakeup' ? '定时唤起' :
        message.kind === 'no_response' ? message.content || '未收到回复' : message.content}</Text>
    </View>)}
  </ScrollView>;
}
