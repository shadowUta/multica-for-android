import { useCallback, useContext, useRef, useState } from 'react';
import { Keyboard, ScrollView, TextInput, View } from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import Folder from 'lucide-react-native/icons/folder';
import FolderLock from 'lucide-react-native/icons/folder-lock';
import FolderPlus from 'lucide-react-native/icons/folder-plus';
import Search from 'lucide-react-native/icons/search';
import X from 'lucide-react-native/icons/x';
import { ActionPressable, Button, EmptyState, IconButton, ReadStatus, Text, ThemeContext, UiIcon, useWorkspaceTextStyle } from './controls';
import { DirectoryCard } from './DirectoryCard';
import { ProjectOwnerRecovery } from './ProjectOwnerRecovery';
import { projectStatuses } from './projectManagement';
import { listProjects } from './projects';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export type ProjectFilter = { query: string; archived: boolean };

export function ProjectList({ workspace, connection, userId, invalidation, onSelect, offsets, onPage, filter, onFilter, onCreate, notice }: {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; onSelect: (id: string) => void;
  offsets: number[]; onPage: (offsets: number[]) => void; filter: ProjectFilter; onFilter: (filter: ProjectFilter) => void;
  userId?: string; onCreate?: () => void; notice?: string;
}) {
  const { styles, colors } = useContext(ThemeContext);
  const input = useWorkspaceTextStyle([styles.searchInput, {fontSize: 16, color: colors.text, minHeight: 48}]);
  const [draft, setDraft] = useState(filter.query);
  const scroll = useRef<ScrollView>(null);
  const offset = offsets.at(-1) ?? 0;
  const read = useCallback(() => listProjects(connection, workspace, offset, filter), [connection, workspace, offset, filter]);
  const snapshot = useRead(read, 20_000, invalidation);
  const { projects, total, nextOffset } = snapshot.data ?? {};

  function changePage(next: number[]) {
    scroll.current?.scrollTo({ y: 0, animated: false });
    onPage(next);
  }
  function apply(query: string, archived: boolean) {
    Keyboard.dismiss();
    setDraft(query);
    if (query === filter.query && archived === filter.archived) return;
    changePage([0]);
    onFilter({ query, archived });
  }
  return <ScrollView ref={scroll} testID="project-list-pane" style={styles.workspaceFrame}
    contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
    <View style={styles.form}>
      <View style={[styles.actions, {justifyContent: 'space-between'}]}>
        <Text accessibilityRole="header" style={styles.detailTitle}>项目目录</Text>
        {onCreate && <Button title="新建项目" icon={FolderPlus} onPress={onCreate} />}
        {userId && <ProjectOwnerRecovery key={JSON.stringify([workspace.id,workspace.slug,userId])} workspace={workspace} connection={connection}
          userId={userId} invalidation={invalidation} onSelect={onSelect} onChanged={() => void snapshot.refresh()}/>}
      </View>
      {!!notice && <Text accessibilityLiveRegion="polite" style={styles.body}>{notice}</Text>}
      <View style={[styles.syncRow, {borderColor: colors.inputBorder, borderWidth: 1, borderRadius: 10}]}>
        <IconButton icon={Search} label="执行项目搜索" onPress={() => apply(draft.trim(), filter.archived)} />
        <TextInput accessibilityLabel="搜索项目名称" placeholder="搜索项目名称" placeholderTextColor={colors.muted}
          value={draft} onChangeText={value => { setDraft(value); if (!value) apply('', filter.archived); }}
          maxLength={240} returnKeyType="search" onSubmitEditing={() => apply(draft.trim(), filter.archived)}
          {...input} />
        {!!draft && <IconButton label="清除项目搜索" icon={X} onPress={() => apply('', filter.archived)} />}
      </View>
      <View style={styles.actions} accessibilityRole="tablist">
        {[false, true].map(archived => {
          const selected = archived === filter.archived;
          const title = archived ? '已归档' : '当前项目';
          return <ActionPressable key={title} accessibilityRole="tab" accessibilityLabel={title} accessibilityState={{selected}}
            onPress={() => apply(draft.trim(), archived)}
            style={({pressed}) => [styles.navigationRow, selected && styles.navigationSelected, pressed && styles.navigationPressed]}>
            <UiIcon icon={archived ? Archive : Folder} color={selected ? colors.focus : colors.muted} size={17} />
            <Text style={styles.label}>{title}</Text>
          </ActionPressable>;
        })}
      </View>
      <ReadStatus {...snapshot} label="项目" summary={total === undefined ? undefined : (filter.query ? '匹配 ' : '共 ') + total + ' 个项目'}
        onRefresh={() => void snapshot.refresh()} />
      {projects?.length === 0 && <EmptyState>{filter.query ? '没有匹配的项目，请调整搜索名称。' :
        offset > 0 ? '这一页没有项目。' : filter.archived ? '暂无已归档项目。' : '此工作区暂无可访问的项目。'}</EmptyState>}
      {!!projects?.length && <View style={styles.directoryCards}>
        {projects.map(project => {
          const visibility = project.private ? '私有项目' : '工作区项目';
          const state = projectStatuses[project.status as keyof typeof projectStatuses] || project.status;
          const caption = [visibility, !filter.archived && state, project.dueDate && ('截止 ' + project.dueDate),
            projects.some(other => other.id !== project.id && other.title === project.title) && project.id].filter(Boolean).join(' · ');
          return <DirectoryCard key={project.id} icon={filter.archived ? Archive : project.private ? FolderLock : Folder} title={project.title}
            description={project.description} caption={caption} label={`${project.title} · ${project.private ? '私有项目' : '项目'} · ${project.id}`}
            disabled={!!snapshot.error} onPress={() => onSelect(project.id)} />;
        })}
      </View>}
      {(offset > 0 || nextOffset !== undefined) && <View style={styles.actions}>
        <IconButton icon={ChevronLeft} label="上一页项目" disabled={!offset || snapshot.loading} onPress={() => changePage(offsets.slice(0, -1))} />
        <Text style={styles.label}>第 {offsets.length} 页</Text>
        <IconButton icon={ChevronRight} label="下一页项目" disabled={nextOffset === undefined || snapshot.loading || !!snapshot.error}
          onPress={() => { if (nextOffset !== undefined) changePage([...offsets, nextOffset]); }} />
      </View>}
    </View>
  </ScrollView>;
}
