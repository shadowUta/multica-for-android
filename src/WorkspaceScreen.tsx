import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo, BackHandler, Keyboard, Modal, Pressable, ScrollView, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, ReadStatus, Text, ThemeContext, WorkspaceFontSizeContext } from './controls';
import { CreateIssueScreen } from './CreateIssueScreen';
import { dispatchKey } from './dispatch';
import { IssueDetailScroll } from './IssueDetailScroll';
import { IssueList, IssueScreen } from './IssueScreen';
import type { Issue } from './issues';
import { ChatScreen, InboxScreen } from './PersonalScreens';
import { ProjectBoard, type BoardPosition } from './ProjectBoard';
import { ProjectList } from './ProjectList';
import { getProject } from './projects';
import { useWorkspaceRealtime } from './realtime';
import type { SessionStorage } from './session';
import { TeamScreen, type TeamPage, type TeamVisit } from './TeamScreen';
import { handOffSidebarFocus } from './sidebarFocus';
import { isAccessError, useRead } from './useRead';
import { AuthError } from './auth';
import { WorkspaceSearch, type SearchPosition } from './WorkspaceSearch';
import { createWorkspaceFontSizeResolver, useWorkspaceFontScale } from './useWorkspaceFontScale';
import { listWorkspaces, loadDevices, type Workspace, type WorkspaceConnection } from './workspaces';

type StorageFactory = (key: string) => SessionStorage;
type WorkspaceTab = 'devices' | 'issues' | 'projects' | 'search' | 'inbox' | 'chat';
type IssueScope = { projectId: string | null };
type RelatedBack = { id: string; scope?: IssueScope; y: number };
export type WorkspaceNavigation = {
  selected?: string;
  detail?: {
    workspaceId: string;
    workspaceSlug: string;
    tab: WorkspaceTab;
    query: string;
    status?: string;
    projectId?: string;
    projectOffsets?: number[];
    page: number;
    issueId: string;
    runId: string;
    search?: SearchPosition;
    fromSearch?: boolean;
    issueScope?: IssueScope;
    relatedBack?: RelatedBack[];
    resourcesOpen?: boolean;
    board?: boolean;
    boardPosition?: BoardPosition;
    listY?: number;
    searchY?: number;
    team?: TeamVisit[];
    teamCatalogY?: number;
    inboxComment?: string;
    chatSession?: string;
  };
};
const sidebarWidth = 240;
const minimumDockWidth = 840;
const minimumSplitWidth = 760;

function NavigationRow({ title, selected, disabled, onPress }: {
  title: string; selected?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.listRow, selected && styles.selectedRow, pressed && styles.pressed, disabled && styles.disabled]}>
      <Text style={styles.rowTitle}>{title}</Text>
    </Pressable>
  );
}

function NavigationLinks({ tab, disabled, onNavigate, onSwitch, onClose }: {
  tab: WorkspaceTab; disabled: boolean; onNavigate: (tab: WorkspaceTab) => void;
  onSwitch: () => void; onClose: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  return (
    <ScrollView contentContainerStyle={styles.drawerContent} keyboardShouldPersistTaps="handled">
      <NavigationRow title="切换工作区" onPress={onSwitch} disabled={disabled} />
      <View style={styles.drawerGroup}>
        <Text accessibilityRole="header" style={styles.label}>工作</Text>
        <NavigationRow title="工作区搜索" selected={tab === 'search'} onPress={() => onNavigate('search')} disabled={disabled} />
        <NavigationRow title="项目" selected={tab === 'projects'} onPress={() => onNavigate('projects')} disabled={disabled} />
        <NavigationRow title="议题" selected={tab === 'issues'} onPress={() => onNavigate('issues')} disabled={disabled} />
        <NavigationRow title="收件箱" selected={tab === 'inbox'} onPress={() => onNavigate('inbox')} disabled={disabled} />
      </View>
      <View style={styles.drawerGroup}>
        <NavigationRow title="聊天" selected={tab === 'chat'} onPress={() => onNavigate('chat')} disabled={disabled} />
        <NavigationRow title="团队" selected={tab === 'devices'} onPress={() => onNavigate('devices')} disabled={disabled} />
      </View>
      <View style={styles.drawerGroup}>
        <NavigationRow title="账号与设置" onPress={onClose} disabled={disabled} />
      </View>
    </ScrollView>
  );
}

function WorkspaceHub({
  workspace, origin, connection, userId, storageFor, navigation, onSwitch, onClose, invalidation, onInvalidate,
}: {
  workspace: Workspace; origin: string; connection: WorkspaceConnection; userId: string; storageFor: StorageFactory;
  navigation?: WorkspaceNavigation;
  onSwitch: () => void; onClose: () => void; invalidation: number; onInvalidate: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const { width, scale, fontScale: windowFontScale } = useWindowDimensions();
  const fontScale = useWorkspaceFontScale(windowFontScale);
  const resolveFontSize = useMemo(createWorkspaceFontSizeResolver, [fontScale, scale]);
  const insets = useSafeAreaInsets();
  const usableWidth = width - insets.left - insets.right;
  const splitWidth = minimumSplitWidth + Math.max(0, fontScale - 1) * 120;
  const canDock = usableWidth >= minimumDockWidth;
  const previous = navigation?.detail;
  const restored = previous?.workspaceId === workspace.id && previous.workspaceSlug === workspace.slug ? previous : undefined;
  const [tab, setTab] = useState<WorkspaceTab>(restored?.tab ?? 'devices');
  const [personalVisited, setPersonalVisited] = useState(() => ({ inbox: tab === 'inbox', chat: tab === 'chat' }));
  const [team, setTeam] = useState<TeamVisit[]>(restored?.team ?? []);
  const teamVisit = team[team.length - 1];
  const teamPage = teamVisit?.page;
  const teamScroll = useRef<IssueDetailScroll>(null);
  const teamCatalogY = useRef(restored?.teamCatalogY ?? 0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [sidebarPreference, setSidebarPreference] = useState<boolean>();
  const docked = canDock && (sidebarPreference ?? usableWidth >= splitWidth + sidebarWidth);
  const [keepSidebar, setKeepSidebar] = useState(docked);
  const sidebarVisible = docked || keepSidebar;
  // A retiring sidebar stays mounted for focus handoff, so keep the final panes visible.
  const contentWidth = usableWidth - (docked ? sidebarWidth : 0);
  const split = tab === 'issues' && contentWidth >= splitWidth;
  const listWidth = Math.min(390, Math.round(contentWidth * 0.38));
  const [query, setQuery] = useState(restored?.query ?? '');
  const [status, setStatus] = useState(restored?.status ?? '');
  const [projectId, setProjectId] = useState(restored?.projectId ?? '');
  const [projectOffsets, setProjectOffsets] = useState(restored?.projectOffsets ?? [0]);
  const [page, setPage] = useState(restored?.page ?? 0);
  const [issueId, setIssueId] = useState(restored?.issueId ?? '');
  const [inboxComment, setInboxComment] = useState(restored?.inboxComment ?? '');
  const [chatSession, setChatSession] = useState(restored?.chatSession ?? '');
  const [runId, setRunId] = useState(restored?.runId ?? '');
  const [search, setSearch] = useState<SearchPosition>(restored?.search ?? { query: '', offset: 0 });
  const [fromSearch, setFromSearch] = useState(restored?.fromSearch ?? false);
  const [issueScope, setIssueScope] = useState(restored?.issueScope);
  const [relatedBack, setRelatedBack] = useState(restored?.relatedBack ?? []);
  const [resourcesOpen, setResourcesOpen] = useState(restored?.resourcesOpen ?? false);
  const [returnOffset, setReturnOffset] = useState(0);
  const [board, setBoard] = useState(restored?.board ?? false);
  const [boardPosition, setBoardPosition] = useState(restored?.boardPosition);
  const [dispatching, setDispatching] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const menuButton = useRef<View>(null);
  const sidebar = useRef<View>(null);
  const closeButton = useRef<View>(null);
  const listScroll = useRef<ScrollView>(null);
  const listOffset = useRef(restored?.listY ?? 0);
  const searchScroll = useRef<ScrollView>(null);
  const searchOffset = useRef(restored?.searchY ?? 0);
  const detailScroll = useRef<IssueDetailScroll>(null);
  const listVisible = tab === 'issues' && (split || !issueId);
  const searchVisible = tab === 'search' && !issueId;
  const storageKey = dispatchKey(origin, userId, workspace.id, issueId);
  const dispatchStorage = useMemo(() => storageFor(storageKey), [storageFor, storageKey]);
  const creationKey = 'create.' + dispatchKey(origin, userId, workspace.id, '');
  const creationScope = useMemo(() => ({
    connection, workspace, userId, key: creationKey, storage: storageFor(creationKey),
  }), [connection, workspace, userId, creationKey, storageFor]);
  const read = useCallback(() => loadDevices(connection, workspace, userId), [connection, workspace, userId]);
  const devices = useRead(read, 20_000, invalidation);
  const readProject = useCallback(() => projectId ? getProject(connection, workspace, projectId) : Promise.resolve(undefined),
    [connection, workspace, projectId]);
  const project = useRead(readProject, 20_000, invalidation);
  const projectRead = useRef<typeof readProject>(undefined);
  const { getCurrent: getProjectRead, revoke: revokeProject } = project;
  useLayoutEffect(() => {
    projectRead.current = readProject;
    return () => { projectRead.current = undefined; };
  }, [readProject]);
  const verifyBoardProject = useCallback(async () => {
    if (projectRead.current !== readProject) return;
    const epoch = getProjectRead().epoch;
    try {
      await readProject();
    } catch (error) {
      if (error instanceof AuthError && isAccessError(error.kind) &&
          projectRead.current === readProject && getProjectRead().epoch === epoch) {
        revokeProject(error.kind);
      }
      throw error;
    }
  }, [readProject, getProjectRead, revokeProject]);
  const projectAvailable = !projectId || !!project.data;
  const projectLost = !!projectId && !!project.error && !project.data;

  useLayoutEffect(() => {
    if (!projectLost) return;
    setIssueId('');
    setRunId('');
    setRelatedBack([]);
    setResourcesOpen(false);
    setBoardPosition(undefined);
  }, [projectLost]);

  useLayoutEffect(() => {
    if (navigation) {
      navigation.detail = {
        workspaceId: workspace.id, workspaceSlug: workspace.slug, tab, query, status, projectId, projectOffsets,
        page, issueId, runId, search, fromSearch, issueScope, board, boardPosition, relatedBack, resourcesOpen, team,
        listY: listOffset.current, searchY: searchOffset.current, teamCatalogY: teamCatalogY.current, inboxComment, chatSession,
      };
    }
  }, [navigation, workspace, tab, query, status, projectId, projectOffsets, page, issueId, runId, search,
    fromSearch, issueScope, board, boardPosition, relatedBack, resourcesOpen, team, inboxComment, chatSession]);

  useLayoutEffect(() => {
    if (docked) {
      setKeepSidebar(true);
      return;
    }
    if (!keepSidebar) return;

    // Both focus checks need the real sidebar subtree before React removes it.
    let current = true;
    const removeSidebar = () => { if (current) setKeepSidebar(false); };
    const handoff = sidebar.current && menuButton.current && handOffSidebarFocus(sidebar.current, menuButton.current);
    if (handoff) void handoff.then(removeSidebar, removeSidebar);
    else removeSidebar();
    return () => { current = false; };
  }, [docked, keepSidebar]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    requestAnimationFrame(() => {
      if (menuButton.current) AccessibilityInfo.sendAccessibilityEvent?.(menuButton.current, 'focus');
    });
  }, []);
  useEffect(() => {
    if (canDock && drawerOpen) closeDrawer();
  }, [canDock, drawerOpen, closeDrawer]);

  useEffect(() => {
    if (!listVisible || listOffset.current === 0) return;
    const y = listOffset.current;
    const frame = requestAnimationFrame(() => listScroll.current?.scrollTo({ y, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [listVisible]);

  useEffect(() => {
    if (!searchVisible) return;
    const frame = requestAnimationFrame(() => searchScroll.current?.scrollTo({ y: searchOffset.current, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [searchVisible]);

  const back = useCallback(() => {
    if (dispatching || createBusy) return;
    if (creating) {
      Keyboard.dismiss();
      setCreating(false);
    }
    else if (drawerOpen) closeDrawer();
    else if (tab === 'devices' && team.length) {
      setTeam(team.slice(0, -1));
    }
    else if (tab === 'chat' && chatSession) {
      setChatSession('');
    }
    else if (runId) {
      setRunId('');
      detailScroll.current?.scrollToTop();
    }
    else if (relatedBack.length) {
      const previous = relatedBack[relatedBack.length - 1];
      setRelatedBack(relatedBack.slice(0, -1));
      setIssueId(previous.id);
      setIssueScope(previous.scope);
      setResourcesOpen(true);
      setReturnOffset(previous.y);
    } else if (issueId) {
      setIssueScope(undefined);
      setIssueId('');
      setInboxComment('');
      setResourcesOpen(false);
      setReturnOffset(0);
    }
    else if (projectId) {
      setProjectId('');
      setBoard(false);
      setBoardPosition(undefined);
      setQuery('');
      setStatus('');
      setPage(0);
      setTab(fromSearch ? 'search' : 'projects');
      setFromSearch(false);
      listOffset.current = 0;
    } else onSwitch();
  }, [dispatching, createBusy, creating, drawerOpen, closeDrawer, runId, issueId, projectId, fromSearch, relatedBack, onSwitch,
    tab, team, chatSession]);

  useEffect(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => listener.remove();
  }, [back]);

  function browseIssues(nextProjectId: string, returnToSearch = false) {
    if (dispatching) return;
    Keyboard.dismiss();
    setTab('issues');
    setProjectId(nextProjectId);
    setBoard(false);
    setBoardPosition(undefined);
    setFromSearch(returnToSearch);
    setIssueScope(undefined);
    setRelatedBack([]);
    setResourcesOpen(false);
    setReturnOffset(0);
    setIssueId('');
    setInboxComment('');
    setRunId('');
    setQuery('');
    setStatus('');
    changePage(0);
  }

  function navigate(next: WorkspaceTab) {
    if ((next === 'inbox' || next === 'chat') && !personalVisited[next]) {
      setPersonalVisited({ ...personalVisited, [next]: true });
    }
    if (next === 'issues' && projectId) browseIssues('');
    else if (next !== tab) {
      setTab(next);
      setFromSearch(false);
      setIssueScope(undefined);
      setRelatedBack([]);
      setResourcesOpen(false);
      setReturnOffset(0);
      setIssueId('');
      setInboxComment('');
      setChatSession('');
      setRunId('');
      if (projectId) {
        setProjectId('');
        setBoard(false);
        setBoardPosition(undefined);
        setQuery('');
        setStatus('');
        changePage(0);
      }
    }
    if (next === 'devices') setTeam([]);
    if (drawerOpen) closeDrawer();
  }

  function openIssue(id: string, expectedProjectId?: string | null) {
    if (dispatching || project.error || id === issueId) return;
    Keyboard.dismiss();
    setIssueScope(expectedProjectId === undefined ? undefined : { projectId: expectedProjectId });
    setRelatedBack([]);
    setResourcesOpen(false);
    setReturnOffset(0);
    setRunId('');
    setIssueId(id);
    detailScroll.current?.scrollToTop();
  }

  function openRelated(id: string, expectedProjectId: string | null) {
    if (dispatching || project.error || !issueId || id === issueId) return;
    Keyboard.dismiss();
    const ancestor = relatedBack.findIndex((entry) => entry.id === id && entry.scope?.projectId === expectedProjectId);
    if (ancestor >= 0) {
      setRelatedBack(relatedBack.slice(0, ancestor));
      setResourcesOpen(true);
      setReturnOffset(relatedBack[ancestor].y);
    } else {
      setRelatedBack([...relatedBack, { id: issueId, scope: issueScope, y: detailScroll.current?.getOffset() ?? 0 }]);
      setResourcesOpen(false);
      setReturnOffset(0);
    }
    setIssueScope({ projectId: expectedProjectId });
    setIssueId(id);
    setRunId('');
  }

  function openRun(id: string) {
    if (id && (dispatching || project.error)) return;
    setRunId(id);
    detailScroll.current?.scrollToTop();
  }

  function resetListScroll() {
    listOffset.current = 0;
    listScroll.current?.scrollTo({ y: 0, animated: false });
  }

  function changePage(next: number) {
    resetListScroll();
    setPage(next);
  }

  function showCreated(issue: Issue) {
    setCreateBusy(false);
    setCreating(false);
    setQuery('');
    setStatus(issue.status);
    changePage(0);
    openIssue(issue.id);
    onInvalidate();
  }

  function openTeam(page: TeamPage) {
    Keyboard.dismiss();
    const lastY = teamScroll.current?.getOffset() ?? 0;
    if (!teamVisit) teamCatalogY.current = lastY;
    setTeam([
      ...team.slice(0, -1),
      ...(teamVisit ? [{ ...teamVisit, y: lastY }] : []),
      { page, y: 0 },
    ]);
  }

  function changeTeamPage(page: TeamPage) {
    setTeam([...team.slice(0, -1), { page, y: 0 }]);
    teamScroll.current?.scrollToTop();
  }

  const teamView = teamPage?.kind === 'runtime' ? 'runtime:' + teamPage.id :
    teamPage?.kind === 'agent' ? 'agent:' + teamPage.scope.agentId :
    teamPage?.kind === 'run' ? 'team-issue:' + teamPage.target.issueId : 'team';
  const pageTitle = creating ? '新建议题' : tab === 'projects' ? '项目' :
    tab === 'search' && !issueId ? '工作区搜索' :
    tab === 'inbox' && !issueId ? '收件箱' :
    tab === 'chat' ? chatSession ? '会话消息' : '聊天' :
    tab === 'devices' ? teamPage?.kind === 'run' ? '运行详情' : teamPage?.kind === 'agent' ? '智能体详情' :
      teamPage ? '设备详情' : '团队' : split || !issueId ? projectId ? board ? '项目看板' : '项目议题' : '议题' :
    runId ? '运行详情' : '议题详情';
  const backLabel = tab === 'devices' && teamPage
    ? teamPage.kind === 'run' ? '返回智能体' : team.length > 1 ? '返回运行设备' : '返回团队'
    : runId ? '返回议题' : relatedBack.length ? '返回原议题' :
    tab === 'inbox' ? '返回收件箱' : tab === 'chat' ? '返回会话列表' :
    tab === 'search' || (!issueId && fromSearch) ? '返回搜索结果' : '返回议题列表';
  const menuLabel = canDock ? (docked ? '收起侧栏' : '展开侧栏') : '打开导航';
  const navigationLinks = <NavigationLinks tab={tab} disabled={dispatching} onNavigate={navigate}
    onSwitch={onSwitch} onClose={onClose} />;
  const content = (
    <View style={styles.workspaceFrame} testID="workspace-hub">
      <View style={styles.workspaceHeader}>
        {creating ? <Pressable accessibilityRole="button" accessibilityLabel="关闭新建议题"
          accessibilityState={{ disabled: createBusy }} disabled={createBusy} onPress={back}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, createBusy && styles.disabled]}>
          <View style={styles.backIcon} pointerEvents="none" importantForAccessibility="no-hide-descendants">
            <View style={styles.backIconHead} />
            <View style={styles.backIconShaft} />
          </View>
        </Pressable> : <Pressable ref={menuButton} testID="workspace-menu" accessibilityRole="button" accessibilityLabel={menuLabel}
          accessibilityState={{ expanded: drawerOpen || docked, disabled: dispatching }} disabled={dispatching}
          onPress={() => {
            if (canDock) setSidebarPreference(!docked);
            else {
              Keyboard.dismiss();
              setDrawerOpen(true);
            }
          }}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, dispatching && styles.disabled]}>
          <Text style={styles.iconText}>☰</Text>
        </Pressable>}
        <View style={styles.headerText}>
          <Text accessibilityRole="header" style={styles.workspaceTitle}>{pageTitle}</Text>
          <Text style={styles.rowCaption} numberOfLines={1}>{workspace.name}</Text>
          {project.data && <Text style={styles.rowCaption} numberOfLines={2}>{project.data.title}</Text>}
        </View>
        {!creating && tab === 'issues' && listVisible && !runId && !projectId && <Pressable accessibilityRole="button"
          accessibilityLabel="新建议题" accessibilityState={{ disabled: dispatching }} disabled={dispatching}
          onPress={() => { Keyboard.dismiss(); setCreating(true); }}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, dispatching && styles.disabled]}>
          <View style={styles.backIcon} pointerEvents="none" importantForAccessibility="no-hide-descendants">
            <View style={styles.addIconHorizontal} />
            <View style={styles.addIconVertical} />
          </View>
        </Pressable>}
        {!creating && ((!!issueId && (!split || !!runId || !!relatedBack.length)) || (!issueId && fromSearch) ||
            (tab === 'devices' && !!teamPage) || (tab === 'chat' && !!chatSession)) &&
          <Pressable accessibilityRole="button" accessibilityLabel={backLabel}
          accessibilityState={{ disabled: dispatching }} disabled={dispatching} onPress={back}
          style={({ pressed }) => [styles.iconButton, pressed && styles.pressed, dispatching && styles.disabled]}>
          <View style={styles.backIcon} pointerEvents="none" importantForAccessibility="no-hide-descendants">
            <View style={styles.backIconHead} />
            <View style={styles.backIconShaft} />
          </View>
        </Pressable>}
      </View>
      {creating && <CreateIssueScreen scope={creationScope} onCreated={showCreated} onBusy={setCreateBusy} />}
      <View style={[styles.workspaceBody, creating && styles.hiddenPane]}>
        {sidebarVisible && <View ref={sidebar} collapsable={false} testID="workspace-sidebar"
          style={[styles.sidebar, { width: sidebarWidth }]}>
          {navigationLinks}
        </View>}
        {tab === 'projects' && <ProjectList workspace={workspace} connection={connection}
          invalidation={invalidation} onSelect={browseIssues} offsets={projectOffsets} onPage={setProjectOffsets} />}
        {(tab === 'search' || fromSearch) && <ScrollView ref={searchScroll} testID="workspace-search-pane"
          style={[styles.workspaceFrame, !searchVisible && styles.hiddenPane]}
          contentContainerStyle={styles.paneContent} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          scrollEventThrottle={16} onScroll={({ nativeEvent }) => {
            if (searchVisible) {
              searchOffset.current = nativeEvent.contentOffset.y;
              if (navigation?.detail) navigation.detail.searchY = searchOffset.current;
            }
          }}>
          <WorkspaceSearch workspace={workspace} connection={connection} position={search}
            onSearch={(position) => {
              searchOffset.current = 0;
              searchScroll.current?.scrollTo({ y: 0, animated: false });
              setSearch(position);
            }}
            invalidation={invalidation} disabled={dispatching || !searchVisible}
            onIssue={openIssue} onProject={(id) => browseIssues(id, true)} />
        </ScrollView>}
        {tab === 'issues' && (
          <ScrollView ref={listScroll} testID="issue-list-pane"
            style={[split ? [styles.splitList, { width: listWidth }] : styles.workspaceFrame, !listVisible && styles.hiddenPane]}
            contentContainerStyle={styles.paneContent} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            scrollEventThrottle={16} onScroll={({ nativeEvent }) => {
              if (listVisible) {
                listOffset.current = nativeEvent.contentOffset.y;
                if (navigation?.detail) navigation.detail.listY = listOffset.current;
              }
            }}>
            {projectId !== '' && <View style={styles.form}>
              <Button title="全部议题" secondary disabled={dispatching} onPress={() => browseIssues('')} />
              <ReadStatus {...project} label="项目" onRefresh={() => void project.refresh()} />
              {projectAvailable && <Button title={board ? '切换到列表' : '切换到看板'} secondary disabled={dispatching || !!project.error}
                onPress={() => { Keyboard.dismiss(); resetListScroll(); setBoard(!board); }} />}
            </View>}
            {projectAvailable && board && projectId !== '' && <ProjectBoard key={projectId}
              workspace={workspace} connection={connection} projectId={projectId} invalidation={invalidation}
              position={boardPosition} onPosition={setBoardPosition}
              verifyProject={verifyBoardProject}
              disabled={dispatching || !!project.error} onIssue={openIssue} onResetScroll={resetListScroll} />}
            {projectAvailable && !board && <IssueList workspace={workspace} connection={connection} projectId={projectId}
              onOpen={openIssue} invalidation={invalidation} selectedId={issueId}
              navigationLocked={dispatching || !!project.error}
              query={query} page={page} status={status} onPage={changePage}
              onSearch={(value) => { setQuery(value); changePage(0); }}
              onStatus={(value) => { setStatus(value); changePage(0); }} />}
          </ScrollView>
        )}
        {issueId && projectAvailable && (
          <IssueDetailScroll ref={detailScroll} issueId={issueId} runId={runId} fontScale={fontScale} returnOffset={returnOffset}
            style={styles.workspaceFrame} contentContainerStyle={styles.paneContent}>
            <IssueScreen key={issueId} workspace={workspace} connection={connection} userId={userId} issueId={issueId}
              projectId={issueScope ? issueScope.projectId : projectId} projectError={project.error}
              runId={runId} onRun={openRun} invalidation={invalidation} storageKey={storageKey}
              dispatchStorage={dispatchStorage} devices={devices.data} devicesFresh={!!devices.data && !devices.error}
              setDispatching={setDispatching} onInvalidate={onInvalidate}
              discussionAnchor={tab === 'inbox' && !relatedBack.length ? inboxComment : undefined}
              resources={{ open: resourcesOpen, disabled: dispatching, onIssue: openRelated,
                toggle: () => setResourcesOpen(!resourcesOpen) }} />
          </IssueDetailScroll>
        )}
        {split && !issueId && projectAvailable && <View style={styles.emptyDetail}>
          <Text style={styles.body}>选择议题以查看详情</Text>
        </View>}
        {personalVisited.inbox && <InboxScreen workspace={workspace} connection={connection} userId={userId}
          invalidation={invalidation} fontScale={fontScale} visible={tab === 'inbox' && !issueId} onIssue={(notification) => {
            if (!notification.issueId) return;
            openIssue(notification.issueId, notification.projectId);
            setInboxComment(notification.commentId ?? '');
          }} />}
        {personalVisited.chat && <ChatScreen workspace={workspace} connection={connection} userId={userId}
          invalidation={invalidation} fontScale={fontScale} visible={tab === 'chat'}
          sessionId={chatSession} onOpen={setChatSession} />}
        {tab === 'devices' && (
          <IssueDetailScroll ref={teamScroll} issueId={teamView}
            runId={teamPage?.kind === 'run' ? teamPage.target.id : ''} fontScale={fontScale}
            returnOffset={teamVisit?.y ?? teamCatalogY.current}
            style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.devicePane]}>
            <TeamScreen key={teamView + (teamPage?.kind === 'run' ? ':' + teamPage.target.id : '')}
              workspace={workspace} connection={connection} userId={userId} catalog={devices}
              invalidation={invalidation} page={teamPage} open={openTeam} changePage={changeTeamPage} />
          </IssueDetailScroll>
        )}
      </View>
      <Modal testID="workspace-drawer" visible={drawerOpen && !canDock} transparent animationType="none"
        statusBarTranslucent navigationBarTranslucent onRequestClose={closeDrawer}
        onShow={() => {
          if (closeButton.current) AccessibilityInfo.sendAccessibilityEvent?.(closeButton.current, 'focus');
        }}>
        <SafeAreaProvider>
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
            {navigationLinks}
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
  return <WorkspaceFontSizeContext.Provider value={resolveFontSize}>{content}</WorkspaceFontSizeContext.Provider>;
}

export function WorkspaceScreen({ connection, userId, origin, storageFor, navigation, onClose }: {
  connection: WorkspaceConnection; userId: string; origin: string; storageFor: StorageFactory; onClose: () => void;
  navigation?: WorkspaceNavigation;
}) {
  const { styles } = useContext(ThemeContext);
  const [selected, setSelected] = useState(navigation?.selected ?? '');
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
    if (navigation?.selected !== undefined) return;
    let live = true;
    const version = selectionVersion.current;
    void selection.read().then((value) => {
      if (live && version === selectionVersion.current && value) {
        if (navigation) navigation.selected = value;
        setSelected(value);
      }
    }).catch(() => { if (live && version === selectionVersion.current) setStorageError(true); });
    return () => { live = false; };
  }, [selection, navigation]);

  useEffect(() => {
    if (navigation && selected && snapshot.data && !activeWorkspace) navigation.detail = undefined;
  }, [navigation, selected, snapshot.data, activeWorkspace]);

  const choose = useCallback((id: string) => {
    const version = ++selectionVersion.current;
    if (navigation) {
      navigation.selected = id;
      navigation.detail = undefined;
    }
    setSelected(id);
    setStorageError(false);
    selectionWrite.current = selectionWrite.current.then(() => selection.write(id)).catch(() => {
      if (version === selectionVersion.current) setStorageError(true);
    });
  }, [selection, navigation]);
  const switchWorkspace = useCallback(() => choose(''), [choose]);

  useEffect(() => {
    if (activeWorkspace) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => listener.remove();
  }, [activeWorkspace, onClose]);

  return (
    <View style={styles.workspaceFrame}>
      {storageError && <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存上次选择的工作区。</Text>}
      {activeWorkspace ? <WorkspaceHub key={dispatchKey(origin, userId, activeWorkspace.id, activeWorkspace.slug)}
        workspace={activeWorkspace} connection={connection} origin={origin} userId={userId}
        storageFor={storageFor} navigation={navigation}
        onSwitch={switchWorkspace} onClose={onClose} invalidation={invalidation} onInvalidate={onInvalidate} /> : (
        <ScrollView style={styles.scroll} contentContainerStyle={styles.paneContent}>
          <View style={styles.syncRow}>
            <Text accessibilityRole="header" style={styles.workspaceTitle}>选择工作区</Text>
            <Button title="返回账号" secondary onPress={onClose} />
          </View>
          <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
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
