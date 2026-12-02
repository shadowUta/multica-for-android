import { randomUUID } from 'expo-crypto';
import {
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { AuthError } from './auth';
import { Button, EmptyState, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import MessageCircle from 'lucide-react-native/icons/message-circle';
import Users from 'lucide-react-native/icons/users';
import { DirectoryCard } from './DirectoryCard';
import { MemberChatHistory } from './MemberChatHistory';
import { MemberChoices, PeopleStatus, useMemberPeople, memberRoomTitle } from './MemberChatPeople';
import { createMemberRoom, listMemberRooms, type MemberChatScope } from './memberChat';
import { displayTime } from './MessageMetadata';
import type { SessionStorage } from './session';
import { useMemberChatRead } from './useMemberChatRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import type { WorkspaceConnection, WorkspaceScope } from './workspaces';

export type MemberChatNavigation = { back: () => boolean };
export type MemberChatHeader = { id: string; title?: string; status?: string; refresh?: () => void };
export type MemberChatContext = MemberChatScope & { origin: string; storageFor: (key: string) => SessionStorage };
type Props = {
  ref?: Ref<MemberChatNavigation>;
  connection: WorkspaceConnection;
  workspace: WorkspaceScope;
  origin: string;
  userId: string;
  fontScale: number;
  invalidation: number;
  storageFor: MemberChatContext['storageFor'];
  conversationId: string;
  onOpen: (id: string) => void;
  onHeader?: (header?: MemberChatHeader) => void;
};

export function MemberChatScreen({
  ref,
  connection,
  workspace,
  origin,
  userId,
  storageFor,
  conversationId,
  ...props
}: Props) {
  const scope = useMemo(
    () => ({ connection, workspace: { id: workspace.id, slug: workspace.slug }, origin, userId, storageFor }),
    [connection, workspace.id, workspace.slug, origin, userId, storageFor],
  );
  const mount = useMemo(() => randomUUID(), [scope]);
  return conversationId ? (
    <MemberChatHistory key={mount + conversationId} ref={ref} scope={scope} roomId={conversationId} {...props} />
  ) : (
    <MemberChatDirectory key={mount} ref={ref} scope={scope} {...props} />
  );
}

function MemberChatDirectory({
  ref,
  scope,
  invalidation,
  onOpen,
}: {
  ref?: Ref<MemberChatNavigation>;
  scope: MemberChatContext;
  invalidation: number;
  onOpen: (id: string) => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const searchStyle = useWorkspaceTextStyle(styles.input);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<'direct' | 'group'>();
  const [limit, setLimit] = useState(30);
  const read = useCallback(() => listMemberRooms(scope), [scope]);
  const rooms = useMemberChatRead(read, 20_000, invalidation);
  const term = query.trim().toLocaleLowerCase();
  const filtered = rooms.data?.filter(room => !term || memberRoomTitle(room, scope.userId).toLocaleLowerCase().includes(term)
    || room.members.some(member => member.id !== scope.userId && member.name.toLocaleLowerCase().includes(term)));
  useImperativeHandle(
    ref,
    () => ({
      back() {
        if (!creating) return false;
        setCreating(undefined);
        return true;
      },
    }),
    [creating],
  );
  if (rooms.error === 'missing')
    return (
      <View style={styles.paneContent}>
        <Text style={styles.body}>此服务尚未提供成员私信与群聊。请联系工作区管理员更新服务。</Text>
        <Button secondary title="重新检查成员聊天" onPress={() => void rooms.refresh()} />
      </View>
    );
  if (creating && rooms.data && !rooms.error)
    return (
      <NewMemberRoom
        key={creating}
        scope={scope}
        kind={creating}
        invalidation={invalidation}
        onOpen={onOpen}
        back={() => setCreating(undefined)}
      />
    );
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={styles.workspaceFrame}
      contentContainerStyle={[styles.paneContent, styles.widePane]}
    >
      <ReadStatus {...rooms} label="成员会话" onRefresh={() => void rooms.refresh()} />
      {rooms.data && (
        <View style={styles.actions}>
          <Button secondary icon={MessageCircle} title="发起私信" disabled={!!rooms.error} onPress={() => setCreating('direct')} />
          <Button secondary icon={Users} title="新建群聊" disabled={!!rooms.error} onPress={() => setCreating('group')} />
        </View>
      )}
      {rooms.data?.length === 0 && <EmptyState>暂无成员会话。</EmptyState>}
      {!!rooms.data?.length && <TextInput accessibilityLabel="搜索成员或群名" placeholder="搜索成员或群名"
        placeholderTextColor={colors.muted} {...searchStyle} value={query}
        onChangeText={value => { setQuery(value); setLimit(30); }} />}
      {!!term && filtered?.length === 0 && !!rooms.data?.length && <EmptyState>没有匹配的会话。</EmptyState>}
      <View style={styles.directoryCards}>
        {filtered?.slice(0, limit).map(room => (
          <DirectoryCard key={room.id} icon={room.kind === 'group' ? Users : MessageCircle}
            title={memberRoomTitle(room, scope.userId)}
            caption={(room.kind === 'group' ? '群聊 · ' + room.members.length + ' 人' : '私信') + ' · ' + displayTime(room.updatedAt)}
            disabled={!!rooms.error} onPress={() => onOpen(room.id)} />
        ))}
      </View>
      {filtered && filtered.length > limit && (
        <Button secondary title="显示更多会话" onPress={() => setLimit((n) => n + 30)} />
      )}
    </ScrollView>
  );
}

function NewMemberRoom({
  scope,
  kind,
  invalidation,
  onOpen,
  back,
}: {
  scope: MemberChatContext;
  kind: 'direct' | 'group';
  invalidation: number;
  onOpen: (id: string) => void;
  back: () => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const group = kind === 'group';
  const people = useMemberPeople(scope, invalidation);
  const form = useWorkspaceForm(scope, 'member-chat.create/' + kind, {
    title: '',
    selected: '[]',
    submissionId: '',
  });
  const selected = useMemo((): string[] => {
    try {
      const ids: unknown = JSON.parse(form.value.selected);
      if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) return ids;
    } catch {
      /* fresh or unavailable draft */
    }
    return [];
  }, [form.value.selected]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [dropping, setDropping] = useState(false);
  const active = useRef(false),
    locked = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const frozen = !!form.value.submissionId;
  const validSelection =
    selected.length > 0 &&
    selected.length <= (group ? 63 : 1) &&
    selected.every((id) => id !== scope.userId && people.data?.some((p) => p.id === id));
  const validTitle =
    !group || (form.value.title.trim().length > 0 && Array.from(form.value.title.trim()).length <= 100);
  const disabled = !form.ready || !!form.error || !!people.error || !people.data || busy;
  async function create() {
    if (disabled || !validSelection || !validTitle || locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice('');
    try {
      const submissionId = form.value.submissionId || randomUUID();
      if (!frozen) form.change({ submissionId });
      const attempt = await form.flush();
      if (!active.current || !attempt || attempt.fields.submissionId !== submissionId) return;
      const room = await createMemberRoom(scope, {
        kind,
        title: group ? form.value.title.trim() : undefined,
        memberIds: selected,
        submissionId,
      });
      await form.clear(attempt);
      if (active.current) onOpen(room.id);
    } catch (error) {
      if (!active.current) return;
      if (error instanceof AuthError && ['forbidden', 'missing', 'request', 'conflict'].includes(error.kind)) {
        form.change({ submissionId: '' });
        setNotice('未能建立会话，请刷新成员列表并核对所选成员。');
        void people.refresh();
      } else setNotice('创建结果尚未确认。可使用原编号再次核对。');
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  }
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={styles.workspaceFrame}
      contentContainerStyle={[styles.paneContent, styles.widePane]}
    >
      <View style={styles.syncRow}>
        <Text accessibilityRole="header" style={[styles.detailTitle, styles.syncSummary]}>
          {group ? '新建群聊' : '发起私信'}
        </Text>
        <Button secondary title="返回会话列表" onPress={back} />
      </View>
      {group && (
        <View style={styles.field}>
          <Text style={styles.label}>群聊名称</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel="群聊名称"
            placeholder="输入群聊名称"
            placeholderTextColor={colors.muted}
            value={form.value.title}
            editable={!disabled && !frozen}
            onChangeText={(title) => form.change({ title })}
          />
        </View>
      )}
      <PeopleStatus people={people} />
      {people.data && !people.error && (
        <MemberChoices
          people={people.data}
          excluded={[scope.userId]}
          selected={selected}
          multiple={group}
          disabled={disabled || frozen}
          onChoose={(id) => {
            const ids = group
              ? selected.includes(id)
                ? selected.filter((person) => person !== id)
                : [...selected, id]
              : [id];
            if (ids.length > 63) {
              setNotice('群聊最多可选择 63 位其他成员。');
              return;
            }
            setNotice('');
            form.change({ selected: JSON.stringify(ids) });
          }}
        />
      )}
      {group && <Text style={styles.rowCaption}>已选择 {selected.length} 位成员</Text>}
      {frozen && <Text style={styles.body}>上次创建结果待核对。</Text>}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {notice}
        </Text>
      )}
      {!!form.error && <Button secondary title={form.error + ' 重试'} onPress={form.retry} />}
      <Button
        title={frozen ? '核对上次创建' : group ? '创建群聊' : '打开私信'}
        disabled={disabled || !validSelection || !validTitle}
        onPress={() => void create()}
      />
      {frozen && !validSelection && people.data && !people.error && (
        <View style={styles.field}>
          <Text style={styles.body}>原来选择的成员已不可用。请先返回会话列表核对创建结果。</Text>
          <Button
            secondary
            title={dropping ? '确认结束本机创建记录' : '结束本机创建记录'}
            onPress={() => {
              if (!dropping) {
                setDropping(true);
                return;
              }
              void form.clear(form.entry).then(
                () => setDropping(false),
                () => setNotice('无法清除本机创建记录。'),
              );
            }}
          />
        </View>
      )}
    </ScrollView>
  );
}
