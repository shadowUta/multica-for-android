import { useCallback, useContext, useState } from 'react';
import { Keyboard, TextInput, View } from 'react-native';
import { Button, EmptyState, ReadStatus, Text, ThemeContext, useWorkspaceTextStyle } from './controls';
import Folder from 'lucide-react-native/icons/folder';
import ListTodo from 'lucide-react-native/icons/list-todo';
import FileText from 'lucide-react-native/icons/file-text';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import Users from 'lucide-react-native/icons/users';
import Bot from 'lucide-react-native/icons/bot';
import Workflow from 'lucide-react-native/icons/workflow';
import BookOpen from 'lucide-react-native/icons/book-open';
import PanelsTopLeft from 'lucide-react-native/icons/panels-top-left';
import Plus from 'lucide-react-native/icons/plus';
import { DirectoryCard } from './DirectoryCard';
import { searchWorkspace, searchPageSize } from './search';
import { useRead } from './useRead';
import { useForegroundRead } from './useForegroundRead';
import { objectGroupLabels, searchWorkspaceObjects, type SearchTarget } from './workspaceObjectSearch';
import type { Workspace, WorkspaceConnection } from './workspaces';
import { WorkspacePins } from './PinnedItemsPanel';

export type SearchPosition = { query: string; offset: number };

export function WorkspaceSearch({ workspace, connection, position, onSearch, invalidation, disabled, onIssue, onProject, userId, onObject }: {
  workspace: Workspace; connection: WorkspaceConnection; position: SearchPosition;
  onSearch: (position: SearchPosition) => void; invalidation: number; disabled: boolean;
  onIssue: (id: string, projectId: string | null) => void; onProject: (id: string) => void;
  userId?: string; onObject?: (target: SearchTarget)=>void;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const inputStyle = useWorkspaceTextStyle([styles.input, styles.searchInput]);
  const { query, offset } = position;
  const [draft, setDraft] = useState(query);
  const read = useCallback(() => query ? searchWorkspace(connection, workspace, query, offset) : Promise.resolve(undefined),
    [connection, workspace, query, offset]);
  const snapshot = useRead(read, 20_000, invalidation);
  const results = snapshot.error ? undefined : snapshot.data;
  const hasObjectSearch=!!onObject;
  const extra=useForegroundRead(useCallback(()=>query && userId && hasObjectSearch && !disabled ?
    searchWorkspaceObjects({workspace,connection,userId},query,offset) : Promise.resolve(undefined),
    [connection,workspace,userId,query,offset,hasObjectSearch,disabled]),30_000,invalidation);
  const objectResults=extra.data;
  const icons={doc:FileText,folder:Folder,chat:MessagesSquare,room:MessagesSquare,agent:Bot,member:Users,squad:Users,
    skill:BookOpen,automation:Workflow,view:ListTodo,page:PanelsTopLeft,command:Plus};
  const submit = () => {
    Keyboard.dismiss();
    const next = draft.trim();
    if (next === query && offset === 0) { void snapshot.refresh(); void extra.refresh(); }
    else onSearch({ query: next, offset: 0 });
  };
  return <View style={styles.form}>
    <View style={styles.searchRow}>
      <TextInput accessibilityLabel="搜索当前工作区" placeholder="搜索议题、文档、会话或成员" placeholderTextColor={colors.muted}
        value={draft} onChangeText={setDraft} onSubmitEditing={submit} returnKeyType="search"
        editable={!disabled} maxLength={240} {...inputStyle} />
      <Button title="搜索" onPress={submit} disabled={disabled || (!draft.trim() && !query)} />
    </View>
    {userId && <WorkspacePins workspace={workspace} connection={connection} userId={userId} invalidation={invalidation}
      disabled={disabled} candidates={[
        ...(results?.issues.map(r => ({kind:'issue' as const, id:r.id, title:r.title})) ?? []),
        ...(results?.projects.map(r => ({kind:'project' as const, id:r.id, title:r.title})) ?? []),
        ...(objectResults?.items.filter(r => r.kind==='view').map(r => ({kind:'view' as const, id:r.id, title:r.title})) ?? []),
      ]} openItem={(item,project) => {
        if (item.kind==='issue') onIssue(item.id,project);
        else if (item.kind==='project') onProject(item.id);
        else onObject?.({kind:'view',id:item.id});
      }} />}
    {!!query && <ReadStatus error={snapshot.error} loading={snapshot.loading || extra.loading} updated={results ? snapshot.updated : 0}
      label="搜索结果" onRefresh={() => {void snapshot.refresh();void extra.refresh();}} />}
    {!!query && !!extra.error && <Text style={styles.rowCaption}>团队、文档和会话目录暂时无法核对。</Text>}
    {results && <>
      {!results.projects.length && !results.issues.length && !extra.loading && !extra.data?.items.length && <EmptyState>
        {offset ? '这一页没有结果。' : '没有找到匹配的内容。'}
      </EmptyState>}
      {!!results.projects.length && <View style={styles.directoryCards}>
        <Text accessibilityRole="header" style={styles.issueGroupTitle}>项目</Text>
        {results.projects.map((project) => <SearchRow project key={project.id} title={project.title} caption="项目"
          disabled={disabled} onPress={() => onProject(project.id)} />)}
      </View>}
      {!!results.issues.length && <View style={styles.directoryCards}>
        <Text accessibilityRole="header" style={styles.issueGroupTitle}>议题</Text>
        {results.issues.map((issue) => <SearchRow key={issue.id} title={issue.title} caption={`议题 ${issue.identifier}`}
          disabled={disabled} onPress={() => onIssue(issue.id, issue.projectId ?? null)} />)}
      </View>}
    </>}
    {objectResults && (Object.keys(objectGroupLabels) as (keyof typeof objectGroupLabels)[]).map(kind=>{
      const group=objectResults.items.filter(row=>row.kind===kind);
      if(!group.length)return null;
      return <View key={kind} style={styles.directoryCards}><Text accessibilityRole="header" style={styles.issueGroupTitle}>{objectGroupLabels[kind]}</Text>
        {group.map(row=><DirectoryCard key={row.id} icon={icons[kind]} title={row.title} caption={row.caption || objectGroupLabels[kind]}
          label={objectGroupLabels[kind]+' '+row.title} disabled={disabled} onPress={()=>onObject?.({kind,id:row.id})} />)}</View>;
    })}
    {!!extra.data?.unavailable.length && <Text style={styles.rowCaption}>部分分类暂时无法读取 · {extra.data.unavailable.join('、')}</Text>}
    {(offset > 0 || results?.hasMore || extra.data?.more) && <View style={styles.actions}>
      {offset > 0 && <Button title="上一页搜索结果" secondary disabled={disabled}
        onPress={() => onSearch({ query, offset: offset - searchPageSize })} />}
      {(results?.hasMore || extra.data?.more) && <Button title="下一页搜索结果" secondary disabled={disabled}
        onPress={() => onSearch({ query, offset: offset + searchPageSize })} />}
    </View>}
  </View>;
}

function SearchRow({ title, caption, disabled, onPress, project }: {
  title: string; caption: string; disabled: boolean; onPress: () => void; project?: boolean;
}) {
  return <DirectoryCard icon={project ? Folder : ListTodo} title={title} caption={caption}
    label={`${caption} ${title}`} disabled={disabled} onPress={onPress} />;
}
