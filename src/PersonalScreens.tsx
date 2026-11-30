import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, View } from 'react-native';
import { ReadingBody } from './ReadingBody';
import { AuthError } from './auth';
import type { ChatPermission, WorkspaceChatAccess } from './chatAccess';
import { ChatComposer } from './ChatComposer';
import { allowsChatDelivery, makeChatDelivery } from './chatDelivery';
import type { SessionStorage } from './session';
import { ActionPressable, Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { IssueDetailScroll, ReadingRow, type ReadingPlace } from './IssueDetailScroll';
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
      if (mark.phase === 'checking' && data.checking.get(item.id) !== mark) continue;
      if (item.read && mark.phase === 'checking') {
        reconciled ??= new Map(marks.current);
        reconciled.set(item.id, { ...mark, phase: 'confirmed' });
      } else if (!item.read && (mark.phase === 'confirmed' || (mark.phase === 'checking' && mark.changed !== undefined))) {
        // A newer unread row supersedes a verified read or a valid POST receipt.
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
    returnOffset={listOffset.current} style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
    <ReadStatus {...snapshot} label="收件箱" onRefresh={() => void refresh()}
      summary={data && `服务端未读 ${data.unread} 条`} />
    {all?.length === 0 && <EmptyState>收件箱暂无通知。</EmptyState>}
    {!!items?.length && <View style={styles.rowGroup}>{items.map((item) => {
      const active = expanded === item.id;
      const markState = readMarks.get(item.id);
      const canMark = !item.issueId && !item.read && (!markState || markState.phase === 'denied');
      const receipt = markState?.phase === 'submitting' ? '正在提交已读请求…' :
        markState?.phase === 'checking' ? '正在核对已读状态。可刷新收件箱重新核对。' :
        markState?.phase === 'denied' ? '服务端拒绝了标记已读。' :
        markState?.phase === 'confirmed' ? markState.changed === undefined ? '重新读取后已确认这条通知为已读。' :
          `服务端已确认，更新了 ${markState.changed} 条通知。` : undefined;
      return <View key={item.id} style={styles.inboxEntry}>
        <ActionPressable accessibilityRole="button" accessibilityState={item.issueId ? { disabled: !!snapshot.error } :
          { expanded: active }} disabled={!!item.issueId && !!snapshot.error}
          style={({ pressed }) => [styles.listRow, styles.inboxRow, pressed && styles.navigationPressed,
            !!item.issueId && !!snapshot.error && styles.disabled]} onPress={() => {
            if (item.issueId) {
              listOffset.current = scroll.current?.getOffset() ?? 0;
              onIssue(item);
            } else {
              setExpanded(active ? '' : item.id);
              setConfirm('');
            }
          }}>
          <Text style={styles.rowTitle}>{item.title}</Text>
          <View style={styles.rowMeta}>
            <Text style={[styles.rowCaption, !item.read && styles.activeStatus]}>
              {item.read ? '已读' : '未读'}{item.identifier ? ' · ' + item.identifier : ''}
            </Text>
            <Text style={styles.rowCaption}>{displayTime(item.createdAt)}</Text>
          </View>
        </ActionPressable>
        {active && (!!item.body || canMark || !!receipt) && <View style={styles.inboxContent}>
          {!!item.body && <Text selectable style={styles.body}>{item.body}</Text>}
          {canMark && <View style={styles.actions}>
            {confirm === item.id ? <>
              <Button title="确认标记已读" disabled={snapshot.loading || !!snapshot.error} onPress={() => void mark()} />
              <Button title="取消" secondary onPress={() => setConfirm('')} />
            </> : <Button title="标记此通知为已读" secondary
              disabled={snapshot.loading || !!snapshot.error} onPress={() => setConfirm(item.id)} />}
          </View>}
          {receipt && <Text accessibilityLiveRegion="polite" style={styles.body}>{receipt}</Text>}
        </View>}
      </View>;
    })}</View>}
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

type ChatPlace = ReadingPlace & { pages: ChatCursor[] };

export function ChatScreen({ connection, workspace, userId, invalidation, fontScale, sessionId, onOpen, origin, storageFor, access, visible = true }: Scope & {
  sessionId: string; onOpen: (id: string) => void; visible?: boolean; access: WorkspaceChatAccess;
  origin?: string; storageFor?: (key: string) => SessionStorage;
}) {
  const { styles } = useContext(ThemeContext);
  const workspaceScope = usePersonalWorkspace(workspace);
  const places = useMemo(() => new Map<string, ChatPlace>(), [connection, workspaceScope, userId]);
  const permissions = useSyncExternalStore(access.subscribe, access.snapshot);
  const read = useCallback(async () => {
    const observed = access.snapshot();
    const sessions = await listChatSessions(connection, workspaceScope, userId);
    for (const session of sessions) {
      const permission = observed.get(session.id);
      if (!permission?.denial || access.snapshot().get(session.id) !== permission) continue;
      try {
        // A directory row alone cannot restore access to its history.
        await access.verify(session.id, permission, () => readChatPage(connection, workspaceScope, userId, session.id));
      } catch (error) {
        if (error instanceof AuthError && (error.kind === 'signedOut' || error.kind === 'sessionChange')) throw error;
      }
    }
    return { sessions, observed };
  }, [access, connection, workspaceScope, userId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const { refresh } = snapshot;
  useLayoutEffect(() => {
    for (const [id, permission] of permissions) {
      if (permission.denial) places.delete(id);
    }
  }, [permissions, places]);
  const previous = useRef(permissions);
  useEffect(() => {
    const before = previous.current;
    previous.current = permissions;
    // Refresh on the transition to denied. Repeated denials only invalidate older reads.
    if ([...permissions].some(([id, permission]) => permission.denial && !before.get(id)?.denial)) void refresh();
  }, [permissions, refresh]);
  const scroll = useRef<IssueDetailScroll>(null);
  const listOffset = useRef(0);
  const [page, setPage] = useState(0);
  const all = snapshot.data?.sessions.filter((item) => {
    const permission = permissions.get(item.id);
    return !permission?.denial && permission?.version === snapshot.data?.observed.get(item.id)?.version;
  });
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
    userId={userId} fontScale={fontScale} places={places} invalidation={invalidation} access={access} permission={permissions.get(sessionId)}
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

function ChatHistory({ connection, workspace, userId, invalidation, sessionId, access, permission, origin, storageFor, fontScale, places }: Scope & {
  sessionId: string; access: WorkspaceChatAccess; permission?: ChatPermission;
  places: Map<string, ChatPlace>;
  origin?: string; storageFor?: (key: string) => SessionStorage;
}) {
  const { styles } = useContext(ThemeContext);
  const scroll = useRef<IssueDetailScroll>(null);
  const [initial] = useState(() => places.get(sessionId));
  const [pages, setPages] = useState<ChatCursor[]>(initial?.pages ?? []);
  const cursor = pages.at(-1);
  const read = useCallback(async () => {
    const observed = access.snapshot().get(sessionId);
    const page = await access.verify(sessionId, observed,
      () => readChatPage(connection, workspace, userId, sessionId, cursor));
    return { page, version: observed?.version };
  }, [access, connection, workspace, userId, sessionId, cursor]);
  const snapshot = useRead(read, 20_000, invalidation);
  const denial = permission?.denial;
  const data = !denial && snapshot.data?.version === permission?.version ? snapshot.data?.page : undefined;
  const onViewDenied = useCallback((kind: 'forbidden' | 'missing') => access.deny(sessionId, kind), [access, sessionId]);
  const delivery = useMemo(() => origin && storageFor && allowsChatDelivery(origin, workspace.id)
    ? makeChatDelivery({ origin, workspace, userId, sessionId, connection, storageFor, onViewDenied }) : undefined,
  [origin, storageFor, workspace, userId, sessionId, connection, onViewDenied]);
  const next = data?.next;
  const canGoOlder = next && !pages.some((page) => page.id === next.id);
  function changePage(value: ChatCursor[]) {
    places.set(sessionId, { pages: value, y: 0 });
    scroll.current?.scrollToTop();
    setPages(value);
  }
  const canSavePlace = () => {
    const currentPermission = access.snapshot().get(sessionId);
    return data && !snapshot.error && !currentPermission?.denial &&
      currentPermission?.version === snapshot.data?.version;
  };
  return <IssueDetailScroll ref={scroll} issueId={sessionId} runId="" fontScale={fontScale}
    returnPlace={initial} onLeave={(place) => {
      if (canSavePlace()) places.set(sessionId, { pages, ...place });
    }} onOffsetChange={(y) => {
      if (canSavePlace()) places.set(sessionId, { pages, y });
    }} style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
    {data && <Text accessibilityRole="header" style={styles.detailTitle}>{data.session.title}</Text>}
    <ReadStatus {...snapshot} error={denial ?? snapshot.error} updated={data ? snapshot.updated : 0} label="消息" onRefresh={() => void snapshot.refresh()} />
    {data && !delivery && <Text style={styles.rowCaption}>聊天发送暂不可用。</Text>}
    {data?.messages.length === 0 && <Text style={styles.body}>{cursor ? '这一页暂无消息。' : '此会话暂无消息。'}</Text>}
    {data && (pages.length > 0 || canGoOlder) && <View style={styles.actions}>
      {canGoOlder && <Button title="更早的消息" secondary disabled={snapshot.loading || !!snapshot.error}
        onPress={() => changePage([...pages, next])} />}
      {pages.length > 0 && <Button title="较新的消息" secondary onPress={() => changePage(pages.slice(0, -1))} />}
    </View>}
    {data?.messages.map((message) => <ReadingRow key={message.id} id={message.id} style={styles.listRow}>
      <Text style={styles.rowCaption}>{message.role === 'user' ? '用户' : message.role === 'assistant' ? '智能体' : message.role}
        {' · '}{displayTime(message.createdAt)}</Text>
      <ReadingBody item={`chat:${sessionId}:${message.id}`} label="聊天消息"
        source={message.kind === 'wakeup' ? '定时唤起' : message.kind === 'no_response' ? message.content || '未收到回复' : message.content} />
    </ReadingRow>)}
    {data && !cursor && delivery && <ChatComposer delivery={delivery} active={data.session.active}
      canSend={!snapshot.error} afterSent={() => void snapshot.refresh()} />}
  </IssueDetailScroll>;
}
