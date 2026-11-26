import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, BackHandler, Keyboard, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, ReadStatus, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import { IssueList, IssueScreen } from './IssueScreen';
import { useWorkspaceRealtime } from './realtime';
import type { SessionStorage } from './session';
import { useRead } from './useRead';
import { listWorkspaces, loadDevices, runtimeStatus, type Workspace, type WorkspaceConnection } from './workspaces';

type DeviceSnapshot = ReturnType<typeof useRead<Awaited<ReturnType<typeof loadDevices>>>>;
type StorageFactory = (key: string) => SessionStorage;
type WorkspaceTab = 'devices' | 'issues';

function NavigationRow({ title, selected, onPress }: {
  title: string; selected?: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={({ pressed }) => [styles.listRow, selected && styles.selectedRow, pressed && styles.pressed]}>
      <Text style={styles.rowTitle}>{title}</Text>
    </Pressable>
  );
}

function Devices({ snapshot }: { snapshot: DeviceSnapshot }) {
  const { styles } = useContext(ThemeContext);
  const [expanded, setExpanded] = useState('');
  const devices = snapshot.data;
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} compact onRefresh={() => void snapshot.refresh()} />
      {devices?.runtimes.length === 0 && <Text style={styles.body}>此工作区暂无可见的 Runtime。</Text>}
      {!!devices?.runtimes.length && <View style={styles.rowGroup}>
        {devices.runtimes.map((runtime) => {
          const agents = devices.agents.filter((agent) => agent.runtimeId === runtime.id);
          const bindings = agents.length ? agents.map((agent) => agent.name).join('、') : '暂无可见的绑定智能体';
          const open = expanded === runtime.id;
          return (
            <View key={runtime.id}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }}
                accessibilityLabel={`${runtime.name} · ${runtimeStatus(runtime)} · ${bindings}`}
                onPress={() => setExpanded(open ? '' : runtime.id)}
                style={({ pressed }) => [styles.listRow, pressed && styles.pressed]}>
                <Text style={styles.rowTitle}>{runtime.name}</Text>
                <View style={styles.rowMeta}>
                  <Text style={[styles.rowCaption, runtime.status === 'online' && styles.positiveStatus]}>
                    {runtimeStatus(runtime)}
                  </Text>
                  <Text style={styles.rowCaption}>{bindings}</Text>
                  <Text importantForAccessibility="no" style={styles.rowCaption}>{open ? '⌃' : '⌄'}</Text>
                </View>
              </Pressable>
              {open && <View style={styles.rowDetails}>
                {runtime.device !== '' && <Text style={styles.body}>{runtime.device}</Text>}
                {runtime.lastSeen !== '' && <Text style={styles.body}>
                  最近心跳 {new Date(runtime.lastSeen).toLocaleString()}
                </Text>}
                <Text selectable style={styles.body}>Runtime ID {runtime.id}</Text>
              </View>}
            </View>
          );
        })}
      </View>}
    </View>
  );
}

function WorkspaceHub({ workspace, origin, connection, userId, storageFor, onSwitch, onClose, invalidation, onInvalidate }: {
  workspace: Workspace; origin: string; connection: WorkspaceConnection; userId: string; storageFor: StorageFactory;
  onSwitch: () => void; onClose: () => void; invalidation: number; onInvalidate: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [tab, setTab] = useState<WorkspaceTab>('devices');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [issueId, setIssueId] = useState('');
  const [runId, setRunId] = useState('');
  const [dispatching, setDispatching] = useState(false);
  const menuButton = useRef<View>(null);
  const closeButton = useRef<View>(null);
  const storageKey = dispatchKey(origin, userId, workspace.id, issueId);
  const dispatchStorage = useMemo(() => storageFor(storageKey), [storageFor, storageKey]);
  const read = useCallback(() => loadDevices(connection, workspace, userId), [connection, workspace, userId]);
  const devices = useRead(read, 20_000, invalidation);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    requestAnimationFrame(() => {
      if (menuButton.current) AccessibilityInfo.sendAccessibilityEvent?.(menuButton.current, 'focus');
    });
  }, []);
  const back = useCallback(() => {
    if (dispatching) return;
    if (drawerOpen) closeDrawer();
    else if (runId) setRunId('');
    else if (issueId) setIssueId('');
    else onSwitch();
  }, [dispatching, drawerOpen, closeDrawer, runId, issueId, onSwitch]);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => listener.remove();
  }, [back]);

  function navigate(next: WorkspaceTab) {
    if (next !== tab) {
      setTab(next);
      setIssueId('');
      setRunId('');
    }
    closeDrawer();
  }

  const pageTitle = runId ? '运行详情' : issueId ? '议题详情' : tab === 'issues' ? '议题' : '运行设备';
  const backLabel = runId ? '返回议题' : '返回议题列表';
  return (
    <View style={styles.workspaceFrame}>
      <View style={styles.workspaceHeader}>
        <Pressable ref={menuButton} accessibilityRole="button" accessibilityLabel="打开导航"
          accessibilityState={{ expanded: drawerOpen, disabled: dispatching }} disabled={dispatching}
          onPress={() => { Keyboard.dismiss(); setDrawerOpen(true); }}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, dispatching && styles.disabled]}>
          <Text style={styles.iconText}>☰</Text>
        </Pressable>
        <View style={styles.headerText}>
          <Text accessibilityRole="header" style={styles.workspaceTitle}>{pageTitle}</Text>
          <Text style={styles.rowCaption} numberOfLines={1}>{workspace.name}</Text>
        </View>
        {!!issueId && <Pressable accessibilityRole="button" accessibilityLabel={backLabel}
          accessibilityState={{ disabled: dispatching }} disabled={dispatching} onPress={back}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, dispatching && styles.disabled]}>
          <Text style={styles.iconText}>‹</Text>
        </Pressable>}
      </View>
      {tab === 'issues' && (
        <ScrollView testID="issue-list-pane" style={[styles.scroll, !!issueId && styles.hiddenPane]}
          contentContainerStyle={styles.paneContent} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <IssueList key={`${query}:${page}`} workspace={workspace} connection={connection}
            onOpen={(id) => { Keyboard.dismiss(); setIssueId(id); }} invalidation={invalidation}
            query={query} page={page} onPage={setPage} onSearch={(value) => { setQuery(value); setPage(0); }} />
        </ScrollView>
      )}
      {issueId ? (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.paneContent}
          keyboardShouldPersistTaps="handled">
          <IssueScreen key={issueId} workspace={workspace} connection={connection} userId={userId} issueId={issueId}
            runId={runId} onRun={setRunId} invalidation={invalidation} storageKey={storageKey}
            dispatchStorage={dispatchStorage} devices={devices.data} devicesFresh={!!devices.data && !devices.error}
            setDispatching={setDispatching} onInvalidate={onInvalidate} />
        </ScrollView>
      ) : tab === 'devices' && (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.paneContent}>
          <Devices snapshot={devices} />
        </ScrollView>
      )}
      <Modal testID="workspace-drawer" visible={drawerOpen} transparent animationType="none"
        statusBarTranslucent navigationBarTranslucent onRequestClose={closeDrawer}
        onShow={() => {
          if (closeButton.current) AccessibilityInfo.sendAccessibilityEvent?.(closeButton.current, 'focus');
        }}>
        <Pressable testID="workspace-scrim" accessible={false} importantForAccessibility="no" tabIndex={-1}
          style={styles.scrim} onPress={closeDrawer} />
        <SafeAreaView style={styles.drawer} accessibilityViewIsModal>
          <View style={styles.workspaceHeader}>
            <View style={styles.headerText}>
              <Text accessibilityRole="header" style={styles.workspaceTitle}>{workspace.name}</Text>
            </View>
            <Pressable ref={closeButton} accessibilityRole="button" accessibilityLabel="关闭导航"
              onPress={closeDrawer} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
              <Text style={styles.iconText}>×</Text>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.drawerContent}>
            <NavigationRow title="切换工作区" onPress={onSwitch} />
            <View style={styles.drawerGroup}>
              <NavigationRow title="议题" selected={tab === 'issues'} onPress={() => navigate('issues')} />
              <NavigationRow title="运行设备" selected={tab === 'devices'} onPress={() => navigate('devices')} />
            </View>
            <View style={styles.drawerGroup}>
              <NavigationRow title="账号与设置" onPress={onClose} />
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal>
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
    <View style={styles.workspaceFrame}>
      {storageError && <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存上次选择的工作区。</Text>}
      {activeWorkspace ? <WorkspaceHub key={activeWorkspace.id + ':' + activeWorkspace.slug}
        workspace={activeWorkspace} connection={connection} origin={origin} userId={userId} storageFor={storageFor}
        onSwitch={switchWorkspace} onClose={onClose} invalidation={invalidation} onInvalidate={onInvalidate} /> : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.paneContent}>
          <View style={styles.syncRow}>
            <Text accessibilityRole="header" style={styles.workspaceTitle}>选择工作区</Text>
            <Button title="返回账号" secondary onPress={onClose} />
          </View>
          <ReadStatus {...snapshot} compact onRefresh={() => void snapshot.refresh()} />
          {selected && snapshot.data && !workspace && <Text accessibilityRole="alert" style={styles.notice}>
            当前账号无权访问，或资源已移除。
          </Text>}
          {snapshot.data?.length === 0 && <Text style={styles.body}>当前账号暂无可访问的工作区。</Text>}
          {snapshot.data?.map((item) => <Button key={item.id} title={item.name} secondary
            disabled={!!snapshot.error} onPress={() => choose(item.id)} />)}
        </ScrollView>
      )}
    </View>
  );
}
