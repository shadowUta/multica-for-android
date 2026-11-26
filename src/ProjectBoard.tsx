import { useCallback, useContext, useState } from 'react';
import { Pressable, View } from 'react-native';
import { readBoardRows, readProjectBoard } from './board';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export type BoardPosition = { groupKey: string; pages: Array<string | null> };

type BoardProps = {
  workspace: Workspace; connection: WorkspaceConnection; projectId: string; invalidation: number;
  disabled: boolean; onIssue: (id: string) => void; onResetScroll: () => void;
  verifyProject: () => Promise<void>;
  position?: BoardPosition; onPosition: (position: BoardPosition) => void;
};

export function ProjectBoard(props: BoardProps) {
  const { workspace, connection, projectId, invalidation, disabled, onResetScroll, position, onPosition } = props;
  const { styles } = useContext(ThemeContext);
  const [chooserOpen, setChooserOpen] = useState(false);
  const read = useCallback(() => readProjectBoard(connection, workspace, projectId), [connection, workspace, projectId]);
  const snapshot = useRead(read, 20_000, invalidation);
  const data = snapshot.error ? undefined : snapshot.data;
  const groups = data?.groups ?? [];
  const active = groups.find((group) => group.key === position?.groupKey) ?? groups[0];
  return <View style={styles.form}>
    <ReadStatus error={snapshot.error} loading={snapshot.loading} updated={data ? snapshot.updated : 0}
      label="看板" onRefresh={() => void snapshot.refresh()} />
    {data && <Text style={styles.rowCaption}>工作流 · {data.workflowName}</Text>}
    {active && <>
      <Button title={`状态组 · ${active.name} · ${active.count}`} secondary disabled={disabled}
        onPress={() => setChooserOpen(!chooserOpen)} />
      {chooserOpen && <View style={styles.form}>
        {groups.map((group) => <Pressable key={group.key} accessibilityRole="button"
          accessibilityLabel={`${group.name}，${group.count} 项议题`}
          accessibilityState={{ selected: group === active, disabled }} disabled={disabled}
          onPress={() => { onPosition({ groupKey: group.key, pages: [null] }); setChooserOpen(false); onResetScroll(); }}
          style={({ pressed }) => [styles.listRow, group === active && styles.selectedRow, pressed && styles.pressed]}>
          <Text style={styles.rowTitle}>{group.name}</Text>
          <Text style={styles.rowCaption}>{group.count} 项议题</Text>
        </Pressable>)}
      </View>}
      <BoardBranch key={active.key} {...props} group={active} />
    </>}
    {data && !active && <Text style={styles.body}>当前项目没有状态组。</Text>}
  </View>;
}

function BoardBranch({ workspace, connection, projectId, group, invalidation, disabled, onIssue, onResetScroll, position,
  onPosition, verifyProject }:
  BoardProps & { group: { key: string; status: string; count: number } }) {
  const { styles } = useContext(ThemeContext);
  const { key, status, count } = group;
  const pages = position?.groupKey === key ? position.pages : [null];
  const cursor = pages[pages.length - 1];
  const changePage = (next: Array<string | null>) => {
    onResetScroll();
    onPosition({ groupKey: key, pages: next });
  };
  const read = useCallback(() => count > 0 || cursor
    ? readBoardRows(connection, workspace, projectId, { key, status }, cursor)
    : Promise.resolve({ issues: [], nextCursor: null }), [count, cursor, connection, workspace, projectId, key, status]);
  const snapshot = useRead(read, 20_000, invalidation, verifyProject);
  const data = !snapshot.error && snapshot.data;
  const nextCursor = data && data.nextCursor;
  return <View style={styles.form}>
    {snapshot.error && <ReadStatus error={snapshot.error} loading={snapshot.loading} updated={0}
      label="状态组" onRefresh={() => void snapshot.refresh()} />}
    {!snapshot.error && !data && <Text accessibilityLiveRegion="polite" style={styles.body}>正在读取状态组…</Text>}
    {data && <>
      {!data.issues.length && <Text accessibilityLiveRegion="polite" style={styles.body}>
        {cursor ? '这一页已无议题。' : '此状态组没有议题。'}
      </Text>}
      {data.issues.map((issue) => <Pressable key={issue.id} accessibilityRole="button"
        accessibilityLabel={`${issue.identifier} · ${issue.title}`} disabled={disabled}
        onPress={() => onIssue(issue.id)} style={({ pressed }) => [styles.listRow, pressed && styles.pressed]}>
        <Text style={styles.rowCaption}>{issue.identifier}</Text>
        <Text style={styles.rowTitle}>{issue.title}</Text>
      </Pressable>)}
    </>}
    {(pages.length > 1 || (data && data.nextCursor)) && <View style={styles.actions}>
      {pages.length > 1 && <Button title="上一页状态组" secondary disabled={disabled}
        onPress={() => changePage(pages.slice(0, -1))} />}
      {nextCursor && !pages.includes(nextCursor) && <Button title="下一页状态组" secondary disabled={disabled}
        onPress={() => changePage([...pages, nextCursor])} />}
    </View>}
  </View>;
}
