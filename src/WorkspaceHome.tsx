import { useCallback, useContext, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { ScrollView, View } from 'react-native';
import Check from 'lucide-react-native/icons/check';
import Plus from 'lucide-react-native/icons/plus';
import { ActionTile, TileGrid } from './ActionTiles';
import { HomeShortcutEditor, type HomeScrollMetrics } from './HomeShortcutEditor';
import { ActionPressable, Button, ReadStatus, Text, ThemeContext } from './controls';
import { workspaceDestinations, type WorkspaceTab } from './NavigationShell';
import { displayTime } from './MessageMetadata';
import { readInbox, type InboxNotification } from './personal';
import type { SessionStorage } from './session';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceForm } from './useWorkspaceForm';
import type { Workspace, WorkspaceConnection } from './workspaces';

const defaults = { shortcuts: 'issues,projects,memberChat' };

export function WorkspaceHome({ workspace, origin, userId, connection, storageFor, invalidation, navigate, onNotification, ref }: {
  workspace: Workspace; origin: string; userId: string; connection: WorkspaceConnection;
  storageFor: (key: string) => SessionStorage; invalidation: number; navigate: (tab: WorkspaceTab) => void;
  onNotification: (notification: InboxNotification) => void; ref?: Ref<{ back: () => boolean }>;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => readInbox(connection, workspace, userId), [connection, workspace, userId]);
  const inbox = useForegroundRead(read, 30_000, invalidation);
  const form = useWorkspaceForm({ origin, userId, workspace, storageFor }, 'home.shortcuts', defaults);
  const [editing, setEditing] = useState(false);
  const [dragging, setDragging] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const metrics = useRef<HomeScrollMetrics>({ offset: 0, height: 0, contentHeight: 0 });
  const shortcuts = [...new Set(form.value.shortcuts.split(',').filter(Boolean))];
  const selected = shortcuts.flatMap(id => workspaceDestinations.filter(item => item.tab === id));
  const available = workspaceDestinations.filter(item => !shortcuts.includes(item.tab));
  const recent = inbox.data?.notifications.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3);

  useImperativeHandle(ref, () => ({
    back() {
      if (!editing) return false;
      setEditing(false);
      return true;
    },
  }), [editing]);

  return <ScrollView ref={scroll} testID="home-scroll" scrollEnabled={!dragging} scrollEventThrottle={16}
    removeClippedSubviews={false}
    onLayout={event => { metrics.current.height = event.nativeEvent.layout.height; }}
    onScroll={event => { metrics.current.offset = event.nativeEvent.contentOffset.y; }}
    onContentSizeChange={(_width, height) => { metrics.current.contentHeight = height; }}
    style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
    <View style={styles.form}>
      <ReadStatus {...inbox} heading="收件摘要" label="收件摘要" onRefresh={() => void inbox.refresh()}
        summary={inbox.data ? `${inbox.data.unread} 条未读` : undefined} />
      {recent?.map(message => <ActionPressable key={message.id} accessibilityRole="button"
        accessibilityLabel={`${message.read ? '已读' : '未读'}，${message.title}`}
        onPress={() => onNotification(message)}
        style={({ pressed }) => [styles.listRow, pressed && styles.navigationPressed]}>
        <Text style={styles.rowTitle}>{message.title}</Text>
        <Text style={styles.rowCaption}>{message.read ? '已读' : '未读'} · {displayTime(message.createdAt)}</Text>
      </ActionPressable>)}
      {recent?.length === 0 && <Text style={styles.rowCaption}>收件箱暂无通知。</Text>}
      <View style={styles.actions}><Button title="查看全部通知" secondary onPress={() => navigate('inbox')} /></View>
    </View>
    <View style={styles.form}>
      <View style={styles.actions}>
        <Text accessibilityRole="header" style={styles.name}>快捷卡片</Text>
        <Button title={editing ? '完成编辑' : '编辑快捷卡片'} icon={editing ? Check : Plus} secondary
          disabled={!form.ready} onPress={() => setEditing(!editing)} />
      </View>
      {!!form.error && <View style={styles.form}>
        <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存快捷卡片。</Text>
        <Button title="重试卡片设置" secondary onPress={form.retry} />
      </View>}
      {selected.length === 0 && <Text style={styles.rowCaption}>可以将常用功能添加到主页。</Text>}
      {editing ? <>
        <HomeShortcutEditor key={JSON.stringify([origin, userId, workspace.id])} selected={selected}
          reorder={order => form.change({ shortcuts: order.join(',') })}
          remove={tab => form.change({ shortcuts: shortcuts.filter(id => id !== tab).join(',') })}
          scroll={scroll} metrics={metrics} onDragging={setDragging} />
        {!!available.length && <Text accessibilityRole="header" style={styles.label}>可添加的卡片</Text>}
        <TileGrid>{available.map(item => <ActionTile key={item.tab} title={item.title} label={`添加${item.title}`}
          icon={item.icon} onPress={() => form.change({ shortcuts: [...shortcuts, item.tab].join(',') })} />)}</TileGrid>
      </> : <TileGrid>{selected.map(item => <ActionTile key={item.tab} title={item.title} icon={item.icon}
        label={`打开${item.title}`} onPress={() => navigate(item.tab)} />)}</TileGrid>}
    </View>
  </ScrollView>;
}
