import { useCallback, useContext, useMemo, useState } from 'react';
import { TextInput, View } from 'react-native';
import { ActionPressable, Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { listMemberPeople, type MemberChatScope, type MemberPerson, type MemberRoom } from './memberChat';
import { useMemberChatRead } from './useMemberChatRead';

export function memberRoomTitle(room: MemberRoom, userId: string) {
  return room.kind === 'direct'
    ? room.members.find((person) => person.id !== userId)?.name || '成员私信'
    : room.title;
}

export function MemberChoices({
  people,
  excluded,
  selected,
  disabled,
  onChoose,
  multiple,
}: {
  people: MemberPerson[];
  excluded: string[];
  selected: string[];
  disabled: boolean;
  onChoose: (id: string) => void;
  multiple: boolean;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const matches = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const omitted = new Set(excluded);
    return people.filter((person) => !omitted.has(person.id) && person.name.toLocaleLowerCase().includes(search));
  }, [people, excluded, query]);
  return (
    <View style={styles.field}>
      <TextInput
        accessibilityLabel="搜索成员"
        placeholder="搜索成员"
        placeholderTextColor={colors.muted}
        value={query}
        onChangeText={(text) => {
          setQuery(text);
          setLimit(30);
        }}
        style={styles.input}
      />
      <View style={styles.rowGroup}>
        {matches.slice(0, limit).map((person) => {
          const checked = selected.includes(person.id);
          return (
            <ActionPressable
              key={person.id}
              accessibilityLabel={person.name}
              accessibilityRole={multiple ? 'checkbox' : 'radio'}
              accessibilityState={{ checked, disabled }}
              disabled={disabled}
              onPress={() => onChoose(person.id)}
              style={({ pressed }) => [styles.listRow, checked && styles.selectedRow, pressed && styles.pressed]}
            >
              <Text style={styles.rowTitle}>{person.name}</Text>
              {checked && <Text style={styles.rowCaption}>已选择</Text>}
            </ActionPressable>
          );
        })}
      </View>
      {!matches.length && <EmptyState>{query ? '没有匹配的成员。' : '没有可选成员。'}</EmptyState>}
      {matches.length > limit && <Button secondary title="显示更多成员" onPress={() => setLimit((n) => n + 30)} />}
    </View>
  );
}

export function useMemberPeople(scope: MemberChatScope, invalidation: number) {
  const read = useCallback(() => listMemberPeople(scope), [scope]);
  return useMemberChatRead(read, 20_000, invalidation);
}

export function PeopleStatus({ people }: { people: ReturnType<typeof useMemberPeople> }) {
  return <ReadStatus {...people} label="工作区成员" onRefresh={() => void people.refresh()} />;
}
