import { useCallback, useContext, useRef } from 'react';
import { ScrollView, View } from 'react-native';
import Folder from 'lucide-react-native/icons/folder';
import FolderLock from 'lucide-react-native/icons/folder-lock';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { DirectoryCard } from './DirectoryCard';
import { listProjects } from './projects';
import { useRead } from './useRead';
import type { Workspace, WorkspaceConnection } from './workspaces';

export function ProjectList({ workspace, connection, invalidation, onSelect, offsets, onPage }: {
  workspace: Workspace; connection: WorkspaceConnection; invalidation: number; onSelect: (id: string) => void;
  offsets: number[]; onPage: (offsets: number[]) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const scroll = useRef<ScrollView>(null);
  const offset = offsets.at(-1) ?? 0;
  const read = useCallback(() => listProjects(connection, workspace, offset), [connection, workspace, offset]);
  const snapshot = useRead(read, 20_000, invalidation);
  const { projects, total, nextOffset } = snapshot.data ?? {};

  function changePage(next: number[]) {
    scroll.current?.scrollTo({ y: 0, animated: false });
    onPage(next);
  }

  return (
    <ScrollView ref={scroll} testID="project-list-pane" style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}
      keyboardShouldPersistTaps="handled">
      <View style={styles.form}>
        <ReadStatus {...snapshot} label="项目" onRefresh={() => void snapshot.refresh()} />
        {projects?.length === 0 && <EmptyState>
          {offset === 0 ? '此工作区暂无可访问的项目。' : '这一页没有项目。'}
        </EmptyState>}
        {!!projects?.length && <View style={styles.directoryCards}>
          {projects.map((project) => {
            const visibility = project.private ? '私有项目' : '工作区项目';
            const sameTitle = projects.some(other => other.id !== project.id && other.title === project.title);
            return <DirectoryCard key={project.id} icon={project.private ? FolderLock : Folder} title={project.title}
              description={project.description} caption={sameTitle ? visibility + ' · ' + project.id : visibility}
              label={`${project.title} · ${project.private ? '私有项目' : '项目'} · ${project.id}`}
              disabled={!!snapshot.error} onPress={() => onSelect(project.id)} />;
          })}
        </View>}
        {(offset > 0 || nextOffset !== undefined) && <View style={styles.actions}>
          <Button title="上一页项目" secondary disabled={!offset || snapshot.loading}
            onPress={() => changePage(offsets.slice(0, -1))} />
          {total !== undefined && <Text style={styles.body}>第 {offsets.length} 页 · 共 {total} 个项目</Text>}
          <Button title="下一页项目" secondary
            disabled={nextOffset === undefined || snapshot.loading || !!snapshot.error}
            onPress={() => { if (nextOffset !== undefined) changePage([...offsets, nextOffset]); }} />
        </View>}
      </View>
    </ScrollView>
  );
}
