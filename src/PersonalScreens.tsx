import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { AuthError } from './auth';
import { ChatComposer } from './ChatComposer';
import { allowsChatDelivery, makeChatDelivery } from './chatDelivery';
import type { SessionStorage } from './session';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { IssueDetailScroll } from './IssueDetailScroll';
import {
  inboxLimit, listChatSessions, markNotificationRead, readChatPage, readInbox, type ChatCursor, type InboxNotification,
} from './personal';
import { isAccessError, useRead } from './useRead';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces';

type Scope = {
  connection: WorkspaceConnection; workspace: WorkspaceScope; userId: string; invalidation: number; fontScale: number;
};
const listPageSize = 20;
type ReadMark = { phase: 'submitting' | 'checking' | 'confirmed' | 'denied'; changed?: number };

function usePersonalWorkspace({ id, slug }: WorkspaceScope) {
  return useMemo(() => ({ id, slug }), [id, slug]);
}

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
  const workspaceScope = usePersonalWorkspace(workspace);
  const marks = useRef(new Map<string, ReadMark>());
  const [readMarks, setReadMarks] = useState(marks.current);
  const read = useCallback(async () => {
    const checking = marks.current;
    return { ...await readInbox(connection, workspaceScope, userId), checking };
  }, [connection, workspaceScope, userId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState('');
  const [confirm, setConfirm] = useState('');
  const scope = useRef<typeof read>(undefined);
  const scroll = useRef<IssueDetailScroll>(null);
  const listOffset = useRef(0);
  const { refresh, revoke } = snapshot;

  useLayoutEffect(() => {
    scope.current = read;
    marks.current = new Map();
    setReadMarks(marks.current);
    return () => { scope.current = undefined; };
  }, [read]);

  function ownMark(id: string, mark: ReadMark) {
    marks.current = new Map(marks.current).set(id, mark);
    setReadMarks(marks.current);
  }

  const data = snapshot.data;
  useLayoutEffect(() => {
    if (!data || snapshot.error) return;
    let reconciled: Map<string, ReadMark> | undefined;
    for (const item of data.notifications) {
      const mark = marks.current.get(item.id);
      if (item.issueId || !mark) continue;
      if (item.read && mark.phase === 'checking' && data.checking.get(item.id) === mark) {
        reconciled ??= new Map(marks.current);
        reconciled.set(item.id, { ...mark, phase: 'confirmed' });
      } else if (!item.read && mark.phase === 'confirmed') {
        // The accepted owner-scoped refresh supersedes a settled receipt.
        reconciled ??= new Map(marks.current);
        reconciled.delete(item.id);
      }
    }
    if (!reconciled) return;
    marks.current = reconciled;
    setReadMarks(reconciled);
  }, [data, snapshot.error]);

  const all = snapshot.data?.notifications;
  const index = Math.min(page, Math.max(0, Math.ceil((all?.length ?? 0) / listPageSize) - 1));
  const items = all?.slice(index * listPageSize, (index + 1) * listPageSize);
  const candidate = items?.find((item) => item.id === confirm && !item.issueId && !item.read);
  useLayoutEffect(() => {
    if (!visible || snapshot.error || (confirm && !candidate)) setConfirm('');
    if (all && index !== page) {
      setPage(index);
      listOffset.current = 0;
      scroll.current?.scrollToTop();
    }
  }, [visible, snapshot.error, confirm, candidate, all, index, page]);

  async function mark() {
    if (!visible || !candidate || scope.current !== read || snapshot.loading || snapshot.error) return;
    const previous = marks.current.get(candidate.id);
    if (previous && previous.phase !== 'denied') return;
    const current = snapshot.getCurrent().result;
    if (!current || !('data' in current) ||
        !current.data.notifications.some((item) => item.id === candidate.id && !item.read && !item.issueId)) return;
    ownMark(candidate.id, { phase: 'submitting' });
    setConfirm('');
    try {
      const changed = await markNotificationRead(connection, workspaceScope, userId, candidate);
      if (scope.current !== read) return;
      ownMark(candidate.id, { phase: 'checking', changed });
    } catch (cause) {
      if (scope.current !== read) return;
      const kind = cause instanceof AuthError ? cause.kind : 'protocol';
      if (isAccessError(kind)) revoke(kind);
      ownMark(candidate.id, { phase: isAccessError(kind) ? 'denied' : 'checking' });
    }
    // Reconcile using a new owner-scoped list and count. An uncertain result
    // stays locked across tab visits and later refreshes never repeat the POST.
    void refresh();
  }

  if (!visible) return null;
  return <IssueDetailScroll ref={scroll} issueId="inbox" runId="" fontScale={fontScale}
    returnOffset={listOffset.current} style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    <ReadStatus {...snapshot} label="收件箱" onRefresh={() => void refresh()} />
    {snapshot.data && <Text accessibilityLiveRegion="polite" style={styles.body}>服务端未读 {snapshot.data.unread} 条</Text>}
    {all?.length === 0 && <Text style={styles.body}>收件箱暂无通知。</Text>}
    {items?.map((item) => {
      const active = expanded === item.id;
      const markState = readMarks.get(item.id);
      const canMark = !item.issueId && !item.read && (!markState || markState.phase === 'denied');
      const receipt = markState?.phase === 'submitting' ? '正在提交已读请求…' :
        markState?.phase === 'checking' ? '正在核对已读状态。可刷新收件箱重新核对。' :
        markState?.phase === 'denied' ? '服务端拒绝了标记已读。' :
        markState?.phase === 'confirmed' ? markState.changed === undefined ? '重新读取后已确认这条通知为已读。' :
          `服务端已确认，更新了 ${markState.changed} 条通知。` : undefined;
      return <View key={item.id} style={styles.form}>
        <Pressable accessibilityRole="button" accessibilityState={item.issueId ? { disabled: !!snapshot.error } :
          { expanded: active }} disabled={!!item.issueId && !!snapshot.error}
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
        {active && canMark && confirm !== item.id && <Button title="标记此通知为已读" secondary
          disabled={snapshot.loading || !!snapshot.error} onPress={() => setConfirm(item.id)} />}
        {active && canMark && confirm === item.id && <View style={styles.actions}>
          <Button title="确认标记已读" disabled={snapshot.loading || !!snapshot.error} onPress={() => void mark()} />
          <Button title="取消" secondary onPress={() => setConfirm('')} />
        </View>}
        {active && receipt && <Text accessibilityLiveRegion="polite" style={styles.body}>{receipt}</Text>}
      </View>;
    })}
    <PageButtons page={index} next={!!all && (index + 1) * listPageSize < all.length}
      loading={snapshot.loading || !!snapshot.error} onPage={(value) => {
        setPage(value);
        setExpanded('');
        setConfirm('');
        listOffset.current = 0;
        scroll.current?.scrollToTop();
      }} />
    {all?.length === inboxLimit && <Text style={styles.rowCaption}>已显示服务端提供的活动通知。</Text>}
  </IssueDetailScroll>;
}

export function ChatScreen({ connection, workspace, userId, invalidation, fontScale, sessionId, onOpen, origin, storageFor, visible = true }: Scope & {
  sessionId: string; onOpen: (id: string) => void; visible?: boolean;
  origin?: string; storageFor?: (key: string) => SessionStorage;
}) {
  const { styles } = useContext(ThemeContext);
  const workspaceScope = usePersonalWorkspace(workspace);
  const denied = useRef(new Map<string, symbol>());
  const [blocked, setBlocked] = useState(denied.current);
  const read = useCallback(async () => {
    const observed = denied.current;
    const sessions = await listChatSessions(connection, workspaceScope, userId);
    const verified = new Map<string, symbol>();
    for (const session of sessions) {
      const token = observed.get(session.id);
      if (!token || denied.current.get(session.id) !== token) continue;
      try {
        // A cached directory may still advertise a session whose history was denied.
        await readChatPage(connection, workspaceScope, userId, session.id);
        verified.set(session.id, token);
      } catch (cause) {
        if (cause instanceof AuthError && (cause.kind === 'signedOut' || cause.kind === 'sessionChange')) throw cause;
      }
    }
    return { sessions, verified };
  }, [connection, workspaceScope, userId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const { refresh } = snapshot;
  const onDenied = useCallback((id: string) => {
    denied.current = new Map(denied.current).set(id, Symbol());
    setBlocked(denied.current);
    void refresh();
  }, [refresh]);
  useLayoutEffect(() => {
    denied.current = new Map();
    setBlocked(denied.current);
  }, [read]);
  useLayoutEffect(() => {
    if (!snapshot.data || snapshot.error) return;
    let next: Map<string, symbol> | undefined;
    for (const [id, token] of snapshot.data.verified) {
      if (denied.current.get(id) !== token) continue;
      next ??= new Map(denied.current);
      next.delete(id);
    }
    if (!next) return;
    denied.current = next;
    setBlocked(next);
  }, [snapshot.data, snapshot.error]);
  const scroll = useRef<IssueDetailScroll>(null);
  const listOffset = useRef(0);
  const [page, setPage] = useState(0);
  const all = snapshot.data?.sessions.filter((item) => !blocked.has(item.id));
  const index = Math.min(page, Math.max(0, Math.ceil((all?.length ?? 0) / listPageSize) - 1));
  useLayoutEffect(() => {
    if (all && page !== index) {
      setPage(index);
      listOffset.current = 0;
      scroll.current?.scrollToTop();
    }
  }, [all, index, page]);

  if (!visible) return null;
  if (sessionId) return <ChatHistory key={sessionId} sessionId={sessionId} connection={connection} workspace={workspaceScope}
    userId={userId} invalidation={invalidation} onDenied={onDenied} denial={blocked.get(sessionId)}
    origin={origin} storageFor={storageFor} />;
  return <IssueDetailScroll ref={scroll} issueId="chat" runId="" fontScale={fontScale} returnOffset={listOffset.current}
    style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    <ReadStatus {...snapshot} label="会话" onRefresh={() => void snapshot.refresh()} />
    {!snapshot.error && all?.length === 0 && <Text style={styles.body}>当前账号暂无可见会话。</Text>}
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

function ChatHistory({ connection, workspace, userId, invalidation, sessionId, onDenied, denial, origin, storageFor }: Omit<Scope, 'fontScale'> & {
  sessionId: string; onDenied: (id: string) => void; denial?: symbol;
  origin?: string; storageFor?: (key: string) => SessionStorage;
}) {
  const { styles } = useContext(ThemeContext);
  const scroll = useRef<ScrollView>(null);
  const [pages, setPages] = useState<ChatCursor[]>([]);
  const cursor = pages.at(-1);
  const read = useCallback(() => readChatPage(connection, workspace, userId, sessionId, cursor),
    [connection, workspace, userId, sessionId, cursor]);
  const activeRead = useRef<typeof read>(undefined);
  useLayoutEffect(() => {
    activeRead.current = read;
    return () => { activeRead.current = undefined; };
  }, [read]);
  const onAccessDenied = useCallback(() => {
    if (activeRead.current === read) onDenied(sessionId);
  }, [onDenied, read, sessionId]);
  const snapshot = useRead(read, 20_000, invalidation, undefined, true, onAccessDenied);
  const { data } = snapshot;
  const { revoke } = snapshot;
  // A write may report a denial after this session was closed and reopened.
  useLayoutEffect(() => { if (denial) revoke('forbidden'); }, [denial, revoke]);
  const onViewDenied = useCallback((kind: 'forbidden' | 'missing') => {
    revoke(kind);
    onDenied(sessionId);
  }, [revoke, onDenied, sessionId]);
  const delivery = useMemo(() => origin && storageFor && allowsChatDelivery(origin, workspace.id)
    ? makeChatDelivery({ origin, workspace, userId, sessionId, connection, storageFor, onViewDenied }) : undefined,
  [origin, storageFor, workspace, userId, sessionId, connection, onViewDenied]);
  const next = data?.next;
  const canGoOlder = next && !pages.some((page) => page.id === next.id);
  function changePage(value: ChatCursor[]) {
    scroll.current?.scrollTo({ y: 0, animated: false });
    setPages(value);
  }
  return <ScrollView ref={scroll} style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}
    keyboardShouldPersistTaps="handled">
    {data && <Text accessibilityRole="header" style={styles.detailTitle}>{data.session.title}</Text>}
    <ReadStatus {...snapshot} label="消息" onRefresh={() => void snapshot.refresh()} />
    {data && !delivery && <Text style={styles.rowCaption}>聊天发送暂不可用。</Text>}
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
    {data && !cursor && delivery && <ChatComposer delivery={delivery} active={data.session.active}
      canSend={!snapshot.error} afterSent={() => void snapshot.refresh()} />}
  </ScrollView>;
}
