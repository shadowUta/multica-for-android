import { useCallback, useContext, useEffect, useState } from 'react';
import { BackHandler, Text, View } from 'react-native';
import { Button, ThemeContext } from './controls';
import { useRead } from './useRead';
import { listWorkspaces, loadDevices, type Runtime, type Workspace, type WorkspaceConnection } from './workspaces';

export function runtimeStatus(runtime: Runtime) {
  if (runtime.status === 'online') return '在线';
  if (runtime.status === 'offline') return '离线';
  return `服务端状态：${runtime.status}`;
}

export function ReadStatus({ error, loading, updated, onRefresh }: {
  error?: string; loading: boolean; updated: number; onRefresh: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const accessLost = error === 'forbidden' || error === 'missing';
  return (
    <View style={styles.field}>
      {error && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.notice}>
        {accessLost ? '当前账号无权访问，或资源已移除。' :
          error === 'network' ? '手机无法连接服务。' : '无法读取数据，请检查服务或稍后重试。'}
        {updated ? ' 下方为上次获取的数据。' : ''}
      </Text>}
      {updated > 0 && <Text style={styles.body}>上次同步 {new Date(updated).toLocaleTimeString()}</Text>}
      <Button title={loading ? '正在刷新…' : '刷新'} secondary disabled={loading} onPress={onRefresh} />
    </View>
  );
}

function Devices({ workspace, connection, userId }: {
  workspace: Workspace; connection: WorkspaceConnection; userId: string;
}) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(() => loadDevices(connection, workspace, userId), [connection, workspace, userId]);
  const snapshot = useRead(read);
  const devices = snapshot.data;
  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" style={styles.name}>{workspace.name} · 运行设备</Text>
      <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
      {devices?.runtimes.length === 0 && <Text style={styles.body}>此工作区暂无可见的 Runtime。</Text>}
      {devices?.runtimes.map((runtime) => {
        const agents = devices.agents.filter((agent) => agent.runtimeId === runtime.id);
        return (
          <View key={runtime.id} style={styles.account}>
            <Text style={styles.name}>{runtime.name}</Text>
            <Text style={styles.label}>{runtimeStatus(runtime)}</Text>
            {runtime.device !== '' && <Text style={styles.body}>{runtime.device}</Text>}
            {runtime.lastSeen !== '' && <Text style={styles.body}>
              最近心跳 {new Date(runtime.lastSeen).toLocaleString()}
            </Text>}
            <Text selectable style={styles.body}>Runtime ID {runtime.id}</Text>
            <Text style={styles.body}>{agents.length ? '当前绑定的智能体' : '暂无可见的绑定智能体'}</Text>
            {agents.map((agent) => <Text key={agent.id} style={styles.label}>{agent.name}</Text>)}
          </View>
        );
      })}
    </View>
  );
}

export function WorkspaceScreen({ connection, userId, onClose }: {
  connection: WorkspaceConnection; userId: string; onClose: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [workspace, setWorkspace] = useState<Workspace>();
  const read = useCallback(() => listWorkspaces(connection), [connection]);
  const snapshot = useRead(read);
  const back = useCallback(() => {
    if (workspace) setWorkspace(undefined);
    else onClose();
  }, [workspace, onClose]);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => listener.remove();
  }, [back]);

  return (
    <View style={styles.form}>
      <View style={styles.actions}>
        <Button title={workspace ? '切换工作区' : '返回账号'} secondary onPress={back} />
      </View>
      {workspace ? <Devices key={workspace.id} workspace={workspace} connection={connection} userId={userId} /> : <>
        <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
        {snapshot.data?.length === 0 && <Text style={styles.body}>当前账号暂无可访问的工作区。</Text>}
        {snapshot.data?.map((item) => <Button key={item.id} title={item.name} secondary
          disabled={!!snapshot.error} onPress={() => setWorkspace(item)} />)}
      </>}
    </View>
  );
}
