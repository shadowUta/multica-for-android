import { useContext, useState } from 'react';
import { View } from 'react-native';
import { AuthError, object } from './auth';
import { Button, Text, ThemeContext } from './controls';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
import type { WorkspaceScope, WorkspaceConnection } from './workspaces';

export function InboxBulkRead({ workspace, connection, issueId, unread, refresh, disabled }: {
  workspace: WorkspaceScope; connection: WorkspaceConnection; issueId?: string; unread: number;
  refresh: () => Promise<unknown>; disabled: boolean;
}) {
  const { styles } = useContext(ThemeContext);
  const scope = workspace.id + '/' + workspace.slug + '/' + (issueId ?? 'all');
  const [confirmedScope, setConfirmedScope] = useState('');
  const write = useWorkspaceWrite(scope);
  async function submit() {
    setConfirmedScope('');
    if (issueId && !/^[a-zA-Z0-9_-]+$/.test(issueId)) throw new AuthError('protocol');
    const path = issueId ? '/api/inbox/issues/' + issueId + '/read' : '/api/inbox/mark-all-read';
    const { count } = object(await connection.request(path, 'POST', workspace.slug));
    if (!Number.isSafeInteger(count) || (count as number) < 0) throw new AuthError('protocol');
    return '已标记 ' + count + ' 条通知。';
  }
  const label = issueId ? '标记此议题通知为已读' : '全部标为已读';
  return <View style={styles.field}>
    {unread > 0 && <View style={styles.actions}>
      {confirmedScope === scope ? <>
        <Text style={styles.body}>{issueId ? '将此议题的所有通知设为已读？' : '将当前工作区的所有通知设为已读？'}</Text>
        <Button title="确认已读" disabled={disabled || write.busy} onPress={() => void write.run(submit, refresh)} />
        <Button title="取消" secondary onPress={() => setConfirmedScope('')} />
      </> : <Button title={label} secondary disabled={disabled || write.busy} onPress={() => setConfirmedScope(scope)} />}
    </View>}
    <WriteNotice text={write.notice} />
  </View>;
}
