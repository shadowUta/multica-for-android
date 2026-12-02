import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { ScrollView, View } from 'react-native';
import { AuthError } from './auth';
import { Button, Text, ThemeContext } from './controls';
import {
  addRoomMember,
  leaveMemberRoom,
  removeRoomMember,
  type MemberChatScope,
  type MemberRoom,
} from './memberChat';
import { MemberChoices, PeopleStatus, useMemberPeople } from './MemberChatPeople';
import type { MemberChatNavigation } from './MemberChatScreen';

type Change = { kind: 'add' | 'remove'; id: string; name: string } | { kind: 'leave' };

export function MemberRoomMembers({
  ref,
  scope,
  room,
  invalidation,
  refresh,
  back,
  left,
  denied,
  writable,
}: {
  ref?: Ref<MemberChatNavigation>;
  scope: MemberChatScope;
  room: MemberRoom;
  invalidation: number;
  refresh: () => Promise<unknown>;
  back: () => void;
  left: () => void;
  denied: () => void;
  writable: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const [adding, setAdding] = useState(false);
  const [change, setChange] = useState<Change>();
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const alive = useRef(false),
    locked = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const group = room.kind === 'group',
    owner = group && room.ownerId === scope.userId;
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (change) scroll.current?.scrollTo({ y: 0, animated: false });
  }, [change]);
  useImperativeHandle(
    ref,
    () => ({
      back() {
        if (change) {
          if (!busy) setChange(undefined);
          return true;
        }
        if (adding && owner) {
          setAdding(false);
          return true;
        }
        return false;
      },
    }),
    [change, adding, busy, owner],
  );
  async function apply() {
    if (!change || locked.current || !writable || !group || (change.kind !== 'leave' && !owner)) return;
    locked.current = true;
    setBusy(true);
    setNotice('');
    try {
      if (change.kind === 'leave') {
        await leaveMemberRoom(scope, room.id);
        if (alive.current) left();
        return;
      }
      if (change.kind === 'add') await addRoomMember(scope, room.id, change.id);
      else await removeRoomMember(scope, room.id, change.id);
      if (alive.current) {
        setAdding(false);
        setChange(undefined);
        await refresh();
      }
    } catch (error) {
      if (!alive.current) return;
      if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        denied();
        return;
      }
      setChange(undefined);
      setAdding(false);
      setNotice('正在重新读取成员名单，请核对变更结果。');
      await refresh();
    } finally {
      locked.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const controlsDisabled = !writable || busy;
  const safeChange =
    group &&
    change &&
    (change.kind === 'leave' ||
      (owner && room.members.some((person) => person.id === change.id) === (change.kind === 'remove')))
      ? change
      : undefined;
  return (
    <ScrollView
      ref={scroll}
      style={styles.workspaceFrame}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.paneContent, styles.widePane]}
    >
      <View style={styles.syncRow}>
        <Text style={[styles.detailTitle, styles.syncSummary]} accessibilityRole="header">
          {group ? '群成员' : '会话成员'} · {room.members.length} 人
        </Text>
        <Button title="返回消息" secondary onPress={back} />
      </View>
      {safeChange && (
        <View style={styles.confirmation}>
          <Text style={styles.body}>
            {safeChange.kind === 'leave'
              ? room.members.length === 1
                ? '你是最后一位群成员。退出将删除这个群聊、消息和附件。'
                : owner
                  ? '退出后将无法读取群消息，群主会转交给最早加入的成员。'
                  : '退出后将无法读取这个群聊的消息和附件。'
              : safeChange.kind === 'add'
                ? '将' + safeChange.name + '加入这个群聊？'
                : '将' + safeChange.name + '移出群聊？'}
          </Text>
          <View style={styles.actions}>
            <Button
              danger={safeChange.kind !== 'add'}
              title={
                safeChange.kind === 'leave'
                  ? '确认退出群聊'
                  : safeChange.kind === 'add'
                    ? '确认添加成员'
                    : '确认移除成员'
              }
              disabled={controlsDisabled}
              onPress={() => void apply()}
            />
            <Button title="取消" secondary disabled={busy} onPress={() => setChange(undefined)} />
          </View>
        </View>
      )}
      {adding && owner ? (
        <AddMember
          scope={scope}
          room={room}
          invalidation={invalidation}
          disabled={controlsDisabled || !!safeChange}
          selected={change?.kind === 'add' ? change.id : ''}
          choose={(id, name) => {
            setChange({ kind: 'add', id, name });
            setNotice('');
          }}
          cancel={() => {
            setChange(undefined);
            setAdding(false);
          }}
        />
      ) : (
        <>
          <View style={styles.rowGroup}>
            {room.members.map((person) => (
              <View key={person.id} style={styles.listRow}>
                <Text style={styles.rowTitle}>{person.name}</Text>
                {(person.id === scope.userId || (group && room.ownerId === person.id)) && (
                  <Text style={styles.rowCaption}>
                    {[person.id === scope.userId ? '你' : '', group && room.ownerId === person.id ? '群主' : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                )}
                {owner && person.id !== scope.userId && (
                  <View style={styles.actions}>
                    <Button
                      secondary
                      danger title={'移除' + person.name}
                      disabled={controlsDisabled || !!safeChange}
                      onPress={() => {
                        setChange({ kind: 'remove', id: person.id, name: person.name });
                        setNotice('');
                      }}
                    />
                  </View>
                )}
              </View>
            ))}
          </View>
          <View style={styles.actions}>
            {owner && room.members.length < 64 && (
              <Button
                secondary
                title="添加群成员"
                disabled={controlsDisabled || !!safeChange}
                onPress={() => {
                  setAdding(true);
                  setNotice('');
                }}
              />
            )}
            {group && (
              <Button
                secondary
                danger title="退出群聊"
                disabled={controlsDisabled || !!safeChange}
                onPress={() => {
                  setChange({ kind: 'leave' });
                  setNotice('');
                }}
              />
            )}
          </View>
        </>
      )}
      {!!notice && (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          {notice}
        </Text>
      )}
    </ScrollView>
  );
}

function AddMember({
  scope,
  room,
  invalidation,
  selected,
  disabled,
  choose,
  cancel,
}: {
  scope: MemberChatScope;
  room: MemberRoom;
  invalidation: number;
  selected: string;
  disabled: boolean;
  choose: (id: string, name: string) => void;
  cancel: () => void;
}) {
  const people = useMemberPeople(scope, invalidation);
  return (
    <>
      <PeopleStatus people={people} />
      {people.data && !people.error && (
        <MemberChoices
          multiple={false}
          people={people.data}
          excluded={room.members.map((item) => item.id)}
          selected={selected ? [selected] : []}
          disabled={disabled}
          onChoose={(id) => {
            const person = people.data?.find((p) => p.id === id);
            if (person) choose(person.id, person.name);
          }}
        />
      )}
      <Button secondary title="返回群成员" onPress={cancel} />
    </>
  );
}
