import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Text, View } from 'react-native';
import { Button, ReadStatus, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import { IssueList, IssueScreen } from './IssueScreen';
import { useWorkspaceRealtime } from './realtime';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import { listWorkspaces, loadDevices, runtimeStatus, type Workspace, type WorkspaceConnection } from './workspaces';

type DeviceSnapshot = ReturnType<typeof useRead<Awaited<ReturnType<typeof loadDevices>>>>;
type StorageFactory = (key: string) => SessionStorage;

function Devices({ workspace, snapshot }: {
  workspace: Workspace; snapshot: DeviceSnapshot;
}) {
  const { styles } = useContext(ThemeContext);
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

function WorkspaceHub({ workspace, origin, connection, userId, storageFor, onSwitch, invalidation, onInvalidate }: {
  workspace: Workspace; origin: string; connection: WorkspaceConnection; userId: string; storageFor: StorageFactory;
  onSwitch: () => void; invalidation: number; onInvalidate: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [tab, setTab] = useState<'devices' | 'issues'>('devices');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [issueId, setIssueId] = useState('');
  const [runId, setRunId] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const storageKey = dispatchKey(origin, userId, workspace.id, issueId);
  const dispatchStorage = useMemo(() => storageFor(storageKey), [storageFor, storageKey]);
  const read = useCallback(() => loadDevices(connection, workspace, userId), [connection, workspace, userId]);
  const devices = useRead(read, 20_000, invalidation);
  const back = useCallback(() => {
    if (dispatching) return;
    if (runId) setRunId('');
    else if (issueId) setIssueId('');
    else onSwitch();
  }, [dispatching, runId, issueId, onSwitch]);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => listener.remove();
  }, [back]);

  return (
    <View style={styles.form}>
      <View style={styles.actions}>
        <Button title={runId ? '返回议题' : issueId ? '返回议题列表' : '切换工作区'}
          secondary onPress={back} disabled={dispatching} />
      </View>
      {!issueId && <View style={styles.actions}>
        <Button title="运行设备" secondary={tab !== 'devices'} onPress={() => setTab('devices')} />
        <Button title="议题" secondary={tab !== 'issues'} onPress={() => setTab('issues')} />
      </View>}
      {issueId ? (
        <IssueScreen key={issueId} workspace={workspace} connection={connection} userId={userId} issueId={issueId}
          runId={runId} onRun={setRunId} invalidation={invalidation} storageKey={storageKey}
          dispatchStorage={dispatchStorage} devices={devices.data} devicesFresh={!!devices.data && !devices.error}
          setDispatching={setDispatching} onInvalidate={onInvalidate} />
      ) : tab === 'issues' ? (
        <IssueList key={`${query}:${page}`} workspace={workspace} connection={connection} onOpen={setIssueId}
          invalidation={invalidation} query={query} page={page} onPage={setPage}
          onSearch={(value) => { setQuery(value); setPage(0); }} />
      ) : <Devices workspace={workspace} snapshot={devices} />}
    </View>
  );
}

export function WorkspaceScreen({ connection, userId, origin, storageFor, onClose }: {
  connection: WorkspaceConnection; userId: string; origin: string; storageFor: StorageFactory; onClose: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [selected, setSelected] = useState('');
  const [invalidation, setInvalidation] = useState(0);
  const [storageError, setStorageError] = useState(false);
  const selectionVersion = useRef(0);
  const selectionWrite = useRef(Promise.resolve());
  const selection = useMemo(() => storageFor(dispatchKey(origin, userId, '', '')), [storageFor, origin, userId]);
  const read = useCallback(() => listWorkspaces(connection), [connection]);
  const snapshot = useRead(read, 20_000, invalidation);
  const workspace = snapshot.data?.find((item) => item.id === selected);
  // The workspace picker refreshes independently of the mounted resource screen.
  // Reuse the same object on unchanged server responses so polling does not reset navigation.
  const selectedId = workspace?.id;
  const selectedSlug = workspace?.slug;
  const selectedName = workspace?.name;
  const activeWorkspace = useMemo(() => selectedId && selectedSlug && selectedName
    ? { id: selectedId, slug: selectedSlug, name: selectedName } : undefined,
  [selectedId, selectedSlug, selectedName]);
  const onInvalidate = useCallback(() => setInvalidation((value) => value + 1), []);
  useWorkspaceRealtime(connection, origin, activeWorkspace?.slug ?? '', onInvalidate);

  useEffect(() => {
    let live = true;
    const version = selectionVersion.current;
    void selection.read().then((value) => {
      if (live && version === selectionVersion.current && value) setSelected(value);
    }).catch(() => { if (live && version === selectionVersion.current) setStorageError(true); });
    return () => { live = false; };
  }, [selection]);

  const choose = useCallback((id: string) => {
    const version = ++selectionVersion.current;
    setSelected(id);
    setStorageError(false);
    selectionWrite.current = selectionWrite.current.then(() => selection.write(id)).catch(() => {
      if (version === selectionVersion.current) setStorageError(true);
    });
  }, [selection]);
  const switchWorkspace = useCallback(() => choose(''), [choose]);

  useEffect(() => {
    if (activeWorkspace) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => listener.remove();
  }, [activeWorkspace, onClose]);

  return (
    <View style={styles.form}>
      {storageError && <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存上次选择的工作区。</Text>}
      {activeWorkspace ? <WorkspaceHub key={activeWorkspace.id + ':' + activeWorkspace.slug}
        workspace={activeWorkspace} connection={connection} origin={origin} userId={userId} storageFor={storageFor}
        onSwitch={switchWorkspace} invalidation={invalidation} onInvalidate={onInvalidate} /> : <>
        <Button title="返回账号" secondary onPress={onClose} />
        <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
        {selected && snapshot.data && !workspace && <Text accessibilityRole="alert" style={styles.notice}>
          当前账号无权访问，或资源已移除。
        </Text>}
        {snapshot.data?.length === 0 && <Text style={styles.body}>当前账号暂无可访问的工作区。</Text>}
        {snapshot.data?.map((item) => <Button key={item.id} title={item.name} secondary
          disabled={!!snapshot.error} onPress={() => choose(item.id)} />)}
      </>}
    </View>
  );
}
