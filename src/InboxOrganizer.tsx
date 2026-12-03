import { useCallback, useContext, useState } from 'react';
import { Switch, View } from 'react-native';
import Archive from 'lucide-react-native/icons/archive';
import Bell from 'lucide-react-native/icons/bell';
import Clock from 'lucide-react-native/icons/clock';
import Ellipsis from 'lucide-react-native/icons/ellipsis';
import Mail from 'lucide-react-native/icons/mail';
import { ConfirmAction } from './AdminForm';
import { Button, EmptyState, IconButton, ReadStatus, Text, ThemeContext } from './controls';
import { displayTime } from './MessageMetadata';
import { archiveMany, archivedPage, getPreferences, keepArchivePreferences, notificationGroups, setPreference,
  snoozedItems, updateInboxItem, type PersonalScope, type InboxTarget, type Preference } from './inboxActions';
import { useRead } from './useRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type ToolsProps = PersonalScope & {refresh: () => Promise<unknown>};
type Folder = 'archive' | 'snoozed' | 'preferences';

export function InboxOrganizer(props: ToolsProps & {folder?: Folder; select: (folder?: Folder) => void}) {
  const {styles} = useContext(ThemeContext);
  const {folder, select} = props;
  return <View style={styles.field}>
    <View style={styles.actions}>
      <Button icon={Archive} title="归档箱" secondary={folder !== 'archive'} onPress={() => select(folder === 'archive' ? undefined : 'archive')} />
      <Button icon={Clock} title="稍后提醒" secondary={folder !== 'snoozed'} onPress={() => select(folder === 'snoozed' ? undefined : 'snoozed')} />
      <IconButton icon={Bell} label="通知偏好" expanded={folder === 'preferences'} onPress={() => select(folder === 'preferences' ? undefined : 'preferences')} />
    </View>
    {folder === 'preferences' && <NotificationPreferences {...props} />}
    {folder === 'archive' && <ArchiveFolder {...props} />}
    {folder === 'snoozed' && <SnoozedFolder {...props} />}
  </View>;
}

function ArchiveFolder(props: ToolsProps) {
  const {styles} = useContext(ThemeContext);
  const {workspace, connection, userId} = props;
  const [before, setBefore] = useState<string[]>([]);
  const cursor = before.at(-1);
  const read = useRead(useCallback(() => archivedPage({workspace, connection, userId}, cursor),
    [workspace, connection, userId, cursor]));
  const update = async () => { await Promise.all([read.refresh(), props.refresh()]); };
  return <View style={styles.field}>
    <ReadStatus {...read} label="归档通知" onRefresh={() => void read.refresh()} />
    {!read.error && read.data?.items.length === 0 && <EmptyState>归档箱为空。</EmptyState>}
    {!read.error && read.data?.items.map(item => <View key={item.id} style={styles.inboxEntry}>
      <Text style={styles.rowTitle}>{item.title}</Text>
      {!!item.body && <Text style={styles.body}>{item.body}</Text>}
      <InboxItemTools {...props} refresh={update} item={item} archived />
    </View>)}
    <View style={styles.actions}>
      {!!before.length && <Button secondary title="上一页" onPress={() => setBefore(before.slice(0,-1))} />}
      {!!read.data?.next && !read.error && <Button secondary title="下一页" onPress={() => setBefore([...before, read.data!.next!])} />}
    </View>
  </View>;
}

function SnoozedFolder(props: ToolsProps) {
  const {styles} = useContext(ThemeContext);
  const {workspace, connection, userId} = props;
  const read = useRead(useCallback(() => snoozedItems({workspace, connection, userId}), [workspace, connection, userId]));
  const write = useWorkspaceWrite(JSON.stringify([workspace.id, userId, 'snoozed']));
  return <View style={styles.field}>
    <ReadStatus {...read} label="稍后提醒" onRefresh={() => void read.refresh()} />
    {!read.error && read.data?.length === 0 && <EmptyState>没有稍后提醒的议题。</EmptyState>}
    {!read.error && read.data?.map(item => <View style={styles.inboxEntry} key={item.id}>
      <Text style={styles.rowTitle}>{item.title}</Text><Text style={styles.rowCaption}>{displayTime(item.until)} 提醒</Text>
      <Button secondary icon={Mail} title="现在移回收件箱" disabled={write.busy}
        onPress={() => void write.run(async () => {await updateInboxItem(props, item, 'unsnooze'); return '已移回收件箱。';},
          () => Promise.all([read.refresh(), props.refresh()]))} />
    </View>)}
    <WriteNotice text={write.notice} />
  </View>;
}

export function InboxItemTools(props: ToolsProps & {item: InboxTarget & {title: string; read: boolean}; archived?: boolean; disabled?: boolean}) {
  const {styles} = useContext(ThemeContext);
  const [open, setOpen] = useState(false);
  const {item, archived, disabled} = props;
  const write = useWorkspaceWrite(JSON.stringify([props.workspace.id, props.userId, item.id]));
  const locked = disabled || write.busy;
  const act = (action: 'archive' | 'unarchive' | 'unread' | 'delete' | 'snooze', delay?: number) =>
    void write.run(async () => {
      const count = await updateInboxItem(props, item, action, delay ? new Date(Date.now() + delay * 3600000) : undefined);
      return '已更新 ' + count + ' 条通知。';
    }, props.refresh);
  return <View style={styles.field}>
    <View style={styles.actions}><IconButton icon={Ellipsis} label={'管理通知，' + item.title} expanded={open}
      disabled={locked} onPress={() => setOpen(!open)} /></View>
    {open && <View style={styles.field}>
      {item.issueId && <Text style={styles.rowCaption}>操作会应用于这个议题的整组通知。</Text>}
      <View style={styles.actions}>
        <Button secondary icon={Archive} title={archived ? '移回收件箱' : '归档'} disabled={locked} onPress={() => act(archived ? 'unarchive' : 'archive')} />
        {!archived && item.read && <Button secondary icon={Mail} title="标为未读" disabled={locked} onPress={() => act('unread')} />}
        {!archived && item.issueId && [1,24,168].map((hours,i) => <Button key={hours} icon={Clock} title={['1 小时后','1 天后','1 周后'][i]} secondary
          disabled={locked} onPress={() => act('snooze', hours)} />)}
      </View>
      <ConfirmAction title="删除通知" prompt="删除后无法恢复。确认删除这些通知？" disabled={!!locked} run={() => act('delete')} />
      <WriteNotice text={write.notice} />
    </View>}
  </View>;
}

export function InboxArchiveActions(props: ToolsProps) {
  const {styles} = useContext(ThemeContext);
  const [open, setOpen] = useState(false);
  const write = useWorkspaceWrite(JSON.stringify([props.workspace.id, props.userId, 'bulk-archive']));
  const actions = {'archive-all-read':'归档所有已读通知', 'archive-completed':'归档已完成议题的通知', 'archive-all':'归档全部通知'} as const;
  return <View style={styles.field}>
    <Button title="批量归档" icon={Archive} secondary expanded={open} onPress={() => setOpen(!open)} />
    {open && (Object.keys(actions) as (keyof typeof actions)[]).map(action => <ConfirmAction key={action} title={actions[action]}
      prompt={'确认' + actions[action] + '？可在归档箱中找回。'} disabled={write.busy}
      run={() => void write.run(async () => '已归档 ' + await archiveMany(props, action) + ' 条通知。', props.refresh)} />)}
    <WriteNotice text={write.notice} />
  </View>;
}

function effectivePreference(key: Preference, value?: string) {
  if (value) return value;
  if (key === 'others_issues') return 'key_updates';
  if (key === 'status_changes' || (key.startsWith('auto_archive_on_') && key !== 'auto_archive_on_agent_trigger')) return 'muted';
  return 'all';
}
function NotificationPreferences(props: PersonalScope) {
  const {styles} = useContext(ThemeContext);
  const {connection, workspace, userId} = props;
  const read = useRead(useCallback(() => getPreferences({connection, workspace, userId}), [workspace, connection, userId]));
  const write = useWorkspaceWrite(JSON.stringify([workspace.id, userId, 'notification-preferences']));
  const [automatic, setAutomatic] = useState(false);
  const values = read.data?.values;
  return <View style={styles.field}>
    <ReadStatus {...read} label="通知偏好" onRefresh={() => void read.refresh()} />
    <Text style={styles.rowCaption}>设置保存在当前账号的工作区中。</Text>
    <View style={styles.actions}>
      <Button title="通知类型" secondary={automatic} onPress={() => setAutomatic(false)} />
      <Button title="操作后自动归档" secondary={!automatic} onPress={() => setAutomatic(true)} />
    </View>
    {!!values && !read.error && (Object.keys(notificationGroups) as Preference[]).filter(key => key.startsWith('auto_archive') === automatic).map(key => {
      const enabled = effectivePreference(key, values[key]) === 'all';
      return <View key={key} style={styles.listRow}>
        <Text style={styles.rowTitle}>{notificationGroups[key]}</Text>
        {key === 'others_issues' && <Text style={styles.rowCaption}>{enabled ? '全部更新' : '仅重要更新'}</Text>}
        <Switch accessibilityLabel={notificationGroups[key]} value={enabled} disabled={write.busy}
          onValueChange={on => void write.run(async () => {
            await setPreference(props, key, on ? 'all' : key === 'others_issues' ? 'key_updates' : 'muted');
            return '通知偏好已保存。';
          }, read.refresh)} />
      </View>;
    })}
    {read.data?.prompt && !read.error && <Button title="保留各工作区现有归档设置" secondary disabled={write.busy}
      onPress={() => void write.run(async () => {await keepArchivePreferences(props); return '已保留原设置。';}, read.refresh)} />}
    <WriteNotice text={write.notice} />
  </View>;
}
