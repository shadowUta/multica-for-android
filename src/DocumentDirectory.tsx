import { useContext, useMemo } from 'react';
import { View } from 'react-native';
import FileText from 'lucide-react-native/icons/file-text';
import Folder from 'lucide-react-native/icons/folder';
import EllipsisVertical from 'lucide-react-native/icons/ellipsis-vertical';
import { ActionPressable, EmptyState, IconButton, Text, ThemeContext, UiIcon } from './controls';
import { directoryEntries, folderPath, type DirectoryEntry } from './documentFiles';
import type { DocumentTree } from './documents';
import { displayTime } from './MessageMetadata';

export function DirectoryPath({ tree, folder, open }: {
  tree: DocumentTree; folder: string; open: (id: string | null) => void;
}) {
  const { styles } = useContext(ThemeContext);
  const path = [{ id: null, title: '工作区文档' }, ...folderPath(tree, folder)];
  return <View style={styles.actions}>
    {path.map((part, index) => index === path.length - 1 ? <Text key={part.id} style={styles.label}>{part.title}</Text> :
      <ActionPressable key={part.id ?? 'root'} accessibilityRole="button" accessibilityLabel={`转到${part.title}`}
        style={({ pressed }) => [styles.navigationRow, pressed && styles.navigationPressed]} onPress={() => open(part.id)}>
        <Text style={styles.rowCaption}>{part.title} ›</Text>
      </ActionPressable>)}
  </View>;
}

export function DocumentDirectory({ tree, folder, onOpen, onActions }: {
  tree: DocumentTree; folder: string | null; onOpen: (entry: DirectoryEntry) => void;
  onActions?: (entry: DirectoryEntry) => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const all = useMemo(() => directoryEntries(tree), [tree]);
  const counts = useMemo(() => {
    const sizes = new Map<string | null, number>();
    for (const item of all) sizes.set(item.parent, (sizes.get(item.parent) ?? 0) + 1);
    return sizes;
  }, [all]);
  const items = useMemo(() => all.filter(item => item.parent === folder).sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  }), [all, folder]);
  if (!items.length) return <EmptyState>此目录为空。</EmptyState>;
  return <View style={styles.rowGroup}>
    {items.map(entry => {
      const isFolder = entry.kind === 'folder';
      const name = entry.title || '无标题文档';
      const detail = isFolder ? `${counts.get(entry.id) ?? 0} 项` : `修订 ${entry.revision}`;
      const caption = entry.updatedAt ? `${detail} · ${displayTime(entry.updatedAt)}` : detail;
      return <View key={entry.kind + entry.id} style={[styles.listRow, styles.syncRow]}>
        <ActionPressable accessibilityRole="button" accessibilityLabel={`${isFolder ? '文件夹' : '文档'}，${name}，${caption}`}
          style={({ pressed }) => [styles.syncSummary, styles.syncRow, { minHeight: 48 }, pressed && styles.navigationPressed]} onPress={() => onOpen(entry)}>
          <UiIcon icon={isFolder ? Folder : FileText} color={isFolder ? colors.focus : colors.muted} />
          <View style={styles.directoryText}><Text style={styles.rowTitle}>{name}</Text><Text style={styles.rowCaption}>{caption}</Text></View>
        </ActionPressable>
        {onActions && <IconButton icon={EllipsisVertical} label={`管理${isFolder ? '文件夹' : '文档'}「${name}」`} onPress={() => onActions(entry)} />}
      </View>;
    })}
  </View>;
}
