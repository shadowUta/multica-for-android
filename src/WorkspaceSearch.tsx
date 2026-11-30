import { useCallback, useContext, useState } from 'react';
import { Keyboard, TextInput, View } from 'react-native';
import { ActionPressable, Button, EmptyState, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import { searchWorkspace, searchPageSize } from './search';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export type SearchPosition = { query: string; offset: number };

export function WorkspaceSearch({ workspace, connection, position, onSearch, invalidation, disabled, onIssue, onProject }: {
  workspace: Workspace; connection: WorkspaceConnection; position: SearchPosition;
  onSearch: (position: SearchPosition) => void; invalidation: number; disabled: boolean;
  onIssue: (id: string, projectId: string | null) => void; onProject: (id: string) => void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const inputStyle = useWorkspaceTextStyle([styles.input, styles.searchInput]);
  const { query, offset } = position;
  const [draft, setDraft] = useState(query);
  const read = useCallback(() => query ? searchWorkspace(connection, workspace, query, offset) : Promise.resolve(undefined),
    [connection, workspace, query, offset]);
  const snapshot = useRead(read, 20_000, invalidation);
  const results = snapshot.error ? undefined : snapshot.data;
  const submit = () => {
    Keyboard.dismiss();
    const next = draft.trim();
    if (next === query && offset === 0) void snapshot.refresh();
    else onSearch({ query: next, offset: 0 });
  };
  return <View style={styles.form}>
    <View style={styles.searchRow}>
      <TextInput accessibilityLabel="搜索当前工作区" placeholder="搜索项目和议题" placeholderTextColor={colors.muted}
        value={draft} onChangeText={setDraft} onSubmitEditing={submit} returnKeyType="search"
        editable={!disabled} maxLength={240} {...inputStyle} />
      <Button title="搜索" onPress={submit} disabled={disabled || (!draft.trim() && !query)} />
    </View>
    {!!query && <ReadStatus error={snapshot.error} loading={snapshot.loading} updated={results ? snapshot.updated : 0}
      label="搜索结果" onRefresh={() => void snapshot.refresh()} />}
    {results && <>
      {!results.projects.length && !results.issues.length && <EmptyState>
        {offset ? '这一页没有结果。' : '当前工作区没有匹配的项目或议题。'}
      </EmptyState>}
      {!!results.projects.length && <View style={styles.rowGroup}>
        <Text accessibilityRole="header" style={styles.issueGroupTitle}>项目</Text>
        {results.projects.map((project) => <SearchRow key={project.id} title={project.title} caption="项目"
          disabled={disabled} onPress={() => onProject(project.id)} />)}
      </View>}
      {!!results.issues.length && <View style={styles.rowGroup}>
        <Text accessibilityRole="header" style={styles.issueGroupTitle}>议题</Text>
        {results.issues.map((issue) => <SearchRow key={issue.id} title={issue.title} caption={`议题 ${issue.identifier}`}
          disabled={disabled} onPress={() => onIssue(issue.id, issue.projectId ?? null)} />)}
      </View>}
    </>}
    {(offset > 0 || results?.hasMore) && <View style={styles.actions}>
      {offset > 0 && <Button title="上一页搜索结果" secondary disabled={disabled}
        onPress={() => onSearch({ query, offset: offset - searchPageSize })} />}
      {results?.hasMore && <Button title="下一页搜索结果" secondary disabled={disabled}
        onPress={() => onSearch({ query, offset: offset + searchPageSize })} />}
    </View>}
  </View>;
}

function SearchRow({ title, caption, disabled, onPress }: {
  title: string; caption: string; disabled: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return <ActionPressable accessibilityRole="button" accessibilityLabel={`${caption} ${title}`}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.listRow, pressed && styles.navigationPressed, disabled && styles.disabled]}>
    <Text style={styles.rowCaption}>{caption}</Text>
    <Text style={styles.rowTitle}>{title}</Text>
  </ActionPressable>;
}
