import { ReadingChoices } from './ReadingBody';
import {
  useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode, type Ref,
} from 'react';
import { Keyboard, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import Plus from 'lucide-react-native/icons/plus';
import X from 'lucide-react-native/icons/x';
import { ActionPressable, Button, EmptyState, IconButton, ReadStatus, Text, ThemeContext, WorkspaceFontSizeContext } from './controls';
import { NavigationShell, sidebarWidth, useSidebarLayout, type WorkspaceTab } from './NavigationShell';
import { WorkspaceHome } from './WorkspaceHome';
import { WorkspaceCreateScreen } from './WorkspaceCreateScreen';
import { WorkspaceDocuments, type DocumentNavigation } from './WorkspaceDocuments';
import { WorkspaceAutomations } from './WorkspaceAutomations';
import { WorkspaceUsageDashboard } from './WorkspaceUsageDashboard';
import { WorkspaceRuntimeManagement } from './WorkspaceRuntimeManagement';
import { WorkspaceAdministration, WorkspaceManagementTiles, type AdministrationHandle } from './WorkspaceAdministration';
import { CreateIssueScreen } from './CreateIssueScreen';
import { useCommentPreferences, WorkspaceIssuePreferences } from './IssueEditingPreferences';
import { workspaceCommentSubmit } from './commentDelivery';
import { dispatchKey } from './dispatch';
import { localStatusEnabled, type StatusDelivery } from './statusDelivery';
import { IssueDetailScroll, type ReadingPlace } from './IssueDetailScroll';
import { IssueList, IssueScreen } from './IssueScreen';
import type { Issue } from './issues';
import { ChatScreen, InboxScreen, type ChatHeader } from './PersonalScreens';
import { MemberChatScreen } from './MemberChatScreen';
import { createChatAccess, type WorkspaceChatAccess } from './chatAccess';
import { ProjectBoard, type BoardPosition } from './ProjectBoard';
import { ProjectList, type ProjectFilter } from './ProjectList';
import { ProjectOperations, type ProjectOperationsRef } from './ProjectOperations';
import Activity from 'lucide-react-native/icons/activity';
import { ProjectManager } from './ProjectManager';
import { ProjectPeople } from './ProjectPeople';
import { readPreviewMember } from './workflowPreviews';
import Settings from 'lucide-react-native/icons/settings';
import Users from 'lucide-react-native/icons/users';
import List from 'lucide-react-native/icons/list';
import Columns3 from 'lucide-react-native/icons/columns-3';
import { getProject } from './projects';
import { useWorkspaceRealtime } from './realtime';
import { useWorkspaceNotifications, WorkspaceNotificationSetting } from './WorkspaceNotifications';
import type { SessionStorage } from './session';
import { TeamScreen, type TeamPage, type TeamVisit } from './TeamScreen';
import { isAccessError, useRead } from './useRead';
import { AuthError } from './auth';
import { WorkspaceSearch, type SearchPosition } from './WorkspaceSearch';
import { searchPages, type SearchTarget, type SearchPage } from './workspaceObjectSearch';
import { createWorkspaceFontSizeResolver, useWorkspaceFontScale } from './useWorkspaceFontScale';
import { listWorkspaces, loadDevices, type Workspace, type WorkspaceConnection } from './workspaces';
import { WorkspaceInvitationInbox } from './WorkspaceInvitationInbox';

type StorageFactory = (key: string) => SessionStorage;
type IssueScope = { projectId: string | null };
type RelatedBack = { id: string; scope?: IssueScope; y: number };
export type WorkspaceNavigation = {
  selected?: string;
  accountOpen?: boolean;
  detail?: {
    workspaceId: string;
    workspaceSlug: string;
    tab: WorkspaceTab;
    query: string;
    status?: string;
    projectId?: string;
    projectOffsets?: number[];
    projectFilter?: ProjectFilter;
    page: number;
    issueId: string;
    runId: string;
    search?: SearchPosition;
    searchTarget?: SearchTarget;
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
    memberConversation?: string;
  };
};
const minimumSplitWidth = 760;

type WorkspaceHeader = {
  scope: string;
  tab: WorkspaceTab;
  title: string;
  projectName?: string;
  backLabel?: string;
  chat?: ChatHeader;
  dispatching: boolean;
  creating: boolean;
  createBusy: boolean;
  canCreate: boolean;
};

type WorkspaceActions = {
  back: () => boolean;
  navigate: (tab: WorkspaceTab) => void;
  openInbox: () => void;
  createIssue: () => void;
};

function WorkspaceHub({
  workspace, origin, connection, userId, storageFor, chatAccess, navigation, scope, showingWorkspace, ref, onHeader, initialTab,
  fontScale, contentWidth, splitWidth, invalidation, onInvalidate, notificationSetting, onSwitchWorkspace, onAddWorkspace,
}: {
  workspace: Workspace; origin: string; connection: WorkspaceConnection; userId: string; storageFor: StorageFactory;
  navigation?: WorkspaceNavigation; scope: string; showingWorkspace: boolean; chatAccess: WorkspaceChatAccess;
  ref: Ref<WorkspaceActions>; onHeader: (header: WorkspaceHeader) => void;
  notificationSetting: ReactNode;
  onSwitchWorkspace: () => void; onAddWorkspace: () => void;
  initialTab: 'home' | 'administration';
  fontScale: number; contentWidth: number; splitWidth: number; invalidation: number; onInvalidate: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const previous = navigation?.detail;
  const restored = previous?.workspaceId === workspace.id && previous.workspaceSlug === workspace.slug ? previous : undefined;
  const [tab, setTab] = useState<WorkspaceTab>(restored?.tab ?? initialTab);
  const homeNavigation = useRef<{ back: () => boolean }>(null);
  const documentNavigation = useRef<DocumentNavigation>(null);
  const automationNavigation = useRef<{ back: () => boolean }>(null);
  const adminNavigation = useRef<AdministrationHandle>(null);
  const [directoryDestination, setDirectoryDestination] = useState<'issue' | 'agent'>();
  const memberNavigation = useRef<{ back: () => boolean }>(null);
  const [personalVisited, setPersonalVisited] = useState(() => ({ inbox: tab === 'inbox', chat: tab === 'chat' }));
  const [team, setTeam] = useState<TeamVisit[]>(restored?.team ?? []);
  const teamVisit = team[team.length - 1];
  const teamPage = teamVisit?.page;
  const [managedRuntime,setManagedRuntime]=useState('');
  const runtimeManager=useRef<{back:()=>boolean}>(null);
  const [readingChoices] = useState(() => new Set<string>());
  const teamScroll = useRef<IssueDetailScroll>(null);
  const teamCatalogY = useRef(restored?.teamCatalogY ?? 0);
  const {issueOpen} = useCommentPreferences();
  const split = issueOpen !== 'page' && tab === 'issues' && directoryDestination !== 'issue' && contentWidth >= splitWidth;
  const listWidth = Math.min(390, Math.round(contentWidth * 0.38));
  const [query, setQuery] = useState(restored?.query ?? '');
  const [status, setStatus] = useState(restored?.status ?? '');
  const [projectId, setProjectId] = useState(restored?.projectId ?? '');
  const [projectFilter, setProjectFilter] = useState<ProjectFilter>(restored?.projectFilter ?? {query: '', archived: false});
  const [projectPanel, setProjectPanel] = useState<'create' | 'settings' | 'members' | 'operations'>();
  const projectOperations = useRef<ProjectOperationsRef>(null);
  const [projectNotice, setProjectNotice] = useState('');
  const [projectBusy, setProjectBusy] = useState(false);
  const readViewer = useCallback(() => readPreviewMember(connection, workspace, userId), [connection, workspace, userId]);
  const projectViewer = useRead(readViewer, 30_000, invalidation, undefined, tab === 'projects' || (!!projectId && tab === 'issues'));
  const mayWriteProject = !projectViewer.error && ['owner','admin','member'].includes(projectViewer.data?.role ?? '');
  const [projectOffsets, setProjectOffsets] = useState(restored?.projectOffsets ?? [0]);
  const [page, setPage] = useState(restored?.page ?? 0);
  const [issueId, setIssueId] = useState(restored?.issueId ?? '');
  const [issueDeletionNotice, setIssueDeletionNotice] = useState('');
  const [inboxComment, setInboxComment] = useState(restored?.inboxComment ?? '');
  const [chatHeader, setChatHeader] = useState<ChatHeader>();
  const [chatSession, setChatSession] = useState(restored?.chatSession ?? '');
  const [memberConversation, setMemberConversation] = useState(restored?.memberConversation ?? '');
  const [memberHeader, setMemberHeader] = useState<ChatHeader>();
  const openMemberConversation = useCallback((id: string) => {
    setMemberHeader(undefined);
    setMemberConversation(id);
  }, []);
  const [runId, setRunId] = useState(restored?.runId ?? '');
  const [search, setSearch] = useState<SearchPosition>(restored?.search ?? { query: '', offset: 0 });
  const [searchTarget,setSearchTarget] = useState<SearchTarget|undefined>(restored?.searchTarget);
  const [fromSearch, setFromSearch] = useState(restored?.fromSearch ?? false);
  const [issueScope, setIssueScope] = useState(restored?.issueScope);
  const [relatedBack, setRelatedBack] = useState(restored?.relatedBack ?? []);
  const [resourcesOpen, setResourcesOpen] = useState(restored?.resourcesOpen ?? false);
  const [returnOffset, setReturnOffset] = useState(0);
  const [board, setBoard] = useState(restored?.board ?? false);
  const [boardPosition, setBoardPosition] = useState(restored?.boardPosition);
  const [dispatchInFlight, setDispatching] = useState(false);
  const [deletingIssue, setDeletingIssue] = useState(false);
  const dispatching = dispatchInFlight || deletingIssue;
  const [creating, setCreating] = useState(false);
  const [createBusy, setCreateBusy] = useState(false);
  const listScroll = useRef<ScrollView>(null);
  const listOffset = useRef(restored?.listY ?? 0);
  const searchScroll = useRef<ScrollView>(null);
  const searchOffset = useRef(restored?.searchY ?? 0);
  const detailScroll = useRef<IssueDetailScroll>(null);
  const issueBeforeRun = useRef<ReadingPlace>(undefined);
  const listVisible = tab === 'issues' && (split || !issueId);
  const searchVisible = tab === 'search' && !issueId;
  const storageKey = dispatchKey(origin, userId, workspace.id, issueId);
  const dispatchStorage = useMemo(() => storageFor(storageKey), [storageFor, storageKey]);
  const runJournal = useCallback((issue: string, run: string) => {
    const key = 'run.' + dispatchKey(origin, userId, workspace.id, JSON.stringify([issue, run]));
    return { key, storage: storageFor(key) };
  }, [origin, userId, workspace.id, storageFor]);
  const statusDelivery = useMemo<StatusDelivery | undefined>(() => {
    const key = 'transition.' + storageKey;
    const delivery = { origin, workspace, connection, userId, issueId, key, storage: storageFor(key) };
    return localStatusEnabled(delivery) ? delivery : undefined;
  }, [origin, workspace, connection, userId, issueId, storageKey, storageFor]);
  const openCommentStorage = useCallback((projectId: string | null) => {
    const key = 'comment.' + dispatchKey(origin, userId, workspace.id, JSON.stringify([issueId, projectId]));
    return { origin, key, storage: storageFor(key), submit: workspaceCommentSubmit(connection, workspace, issueId) };
  }, [origin, userId, workspace, issueId, storageFor, connection]);
  const creationKey = 'create.' + dispatchKey(origin, userId, workspace.id, '');
  const creationScope = useMemo(() => ({
    connection, workspace, userId, key: creationKey, storage: storageFor(creationKey),quick:{connection,workspace,userId,origin,storageFor},
  }), [connection, workspace, userId, creationKey, storageFor,origin]);
  const read = useCallback(() => loadDevices(connection, workspace, userId), [connection, workspace, userId]);
  const devices = useRead(read, 20_000, invalidation, undefined,
    tab === 'devices' || tab === 'automations' || !!issueId);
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
        workspaceId: workspace.id, workspaceSlug: workspace.slug, tab, query, status, projectId, projectOffsets, projectFilter,
        page, issueId, runId, search, searchTarget, fromSearch, issueScope, board, boardPosition, relatedBack, resourcesOpen, team,
        listY: listOffset.current, searchY: searchOffset.current, teamCatalogY: teamCatalogY.current, inboxComment, chatSession, memberConversation,
      };
    }
  }, [navigation, workspace, tab, query, status, projectId, projectOffsets, projectFilter, page, issueId, runId, search,
    fromSearch, searchTarget, issueScope, board, boardPosition, relatedBack, resourcesOpen, team, inboxComment, chatSession, memberConversation]);

  useEffect(() => {
    if (!showingWorkspace || !listVisible || listOffset.current === 0) return;
    const y = listOffset.current;
    const frame = requestAnimationFrame(() => listScroll.current?.scrollTo({ y, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [listVisible, showingWorkspace]);

  useEffect(() => {
    if (!showingWorkspace || !searchVisible) return;
    const frame = requestAnimationFrame(() => searchScroll.current?.scrollTo({ y: searchOffset.current, animated: false }));
    return () => cancelAnimationFrame(frame);
  }, [searchVisible, showingWorkspace]);

  const returnSearch = useCallback(()=>{
    Keyboard.dismiss();
    setSearchTarget(undefined);
    setDirectoryDestination(undefined);
    setTab('search');
    setIssueScope(undefined); setIssueId(''); setRelatedBack([]); setResourcesOpen(false);
    setChatSession(''); openMemberConversation(''); setTeam([]); setManagedRuntime('');
    setFromSearch(false);
  },[openMemberConversation]);
  const back = useCallback(() => {
    if (dispatching || createBusy || projectBusy) return true;
    setIssueDeletionNotice('');
    if (projectPanel === 'operations' && projectOperations.current?.back()) return true;
    if (projectPanel) { Keyboard.dismiss(); setProjectPanel(undefined); if (searchTarget?.kind==='command' && searchTarget.id==='new-project') returnSearch(); return true; }
    if (tab === 'home' && homeNavigation.current?.back()) return true;
    if (tab === 'docs' && documentNavigation.current?.back()) return true;
    if (tab === 'automations' && automationNavigation.current?.back()) return true;
    if (tab === 'administration' && adminNavigation.current?.back()) return true;
    if (tab==='devices' && managedRuntime) {
      if(!runtimeManager.current?.back())setManagedRuntime('');
      return true;
    }
    if (tab === 'memberChat') {
      if (memberNavigation.current?.back()) return true;
      if (memberConversation) { if(searchTarget?.kind==='room')returnSearch();else openMemberConversation(''); return true; }
    }
    if (creating) {
      Keyboard.dismiss();
      setCreating(false);
      if(searchTarget?.kind==='command' && searchTarget.id==='new-issue') returnSearch();
    }
    else if (tab === 'devices' && team.length) {
      setTeam(team.slice(0, -1));
      if (directoryDestination === 'agent' && team.length === 1) {
        setDirectoryDestination(undefined);
        setTab('administration');
      } else if (searchTarget?.kind==='agent' && team.length===1) returnSearch();
    }
    else if (tab === 'chat' && chatSession) {
      if(searchTarget?.kind==='chat')returnSearch();else setChatSession('');
    }
    else if (runId) {
      setReturnOffset(issueBeforeRun.current?.y ?? 0);
      setRunId('');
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
      if (directoryDestination === 'issue') {
        setDirectoryDestination(undefined);
        setTab('administration');
      }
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
    } else if (searchTarget) returnSearch();
    else if (tab !== 'home') setTab('home');
    else return false;
    return true;
  }, [dispatching, createBusy, projectBusy, projectPanel, creating, runId, issueId, projectId, fromSearch, relatedBack, tab, team, managedRuntime, chatSession, memberConversation, openMemberConversation, directoryDestination,searchTarget,returnSearch]);

  function browseIssues(nextProjectId: string, returnToSearch = false) {
    if (dispatching) return;
    setIssueDeletionNotice('');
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
    if (dispatching || createBusy || projectBusy) return;
    setIssueDeletionNotice('');
    setDirectoryDestination(undefined);
    setSearchTarget(undefined);
    setManagedRuntime('');
    setProjectPanel(undefined); setProjectNotice('');
    if (creating) setCreating(false);
    if ((next === 'inbox' || next === 'chat') && !personalVisited[next]) {
      setPersonalVisited({ ...personalVisited, [next]: true });
    }
    if (next === 'issues' && projectId) browseIssues('');
    else if (next !== tab || (next === 'inbox' && issueId)) {
      setTab(next);
      setFromSearch(false);
      setIssueScope(undefined);
      setRelatedBack([]);
      setResourcesOpen(false);
      setReturnOffset(0);
      setIssueId('');
      setInboxComment('');
      setChatSession('');
      openMemberConversation('');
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
  }

  function openSearchTarget(target:SearchTarget) {
    if (dispatching || createBusy || projectBusy) return;
    const {kind,id}=target;
    let screen:WorkspaceTab;
    if (kind==='page') {
      if (!Object.hasOwn(searchPages,id)) return;
      screen=id as SearchPage;
    } else if (kind==='command') {
      const commands={ 'new-issue':'issues','new-project':'projects','new-automation':'automations' } as const;
      if (!Object.hasOwn(commands,id)) return;
      screen=commands[id as keyof typeof commands];
    } else {
      const tabs={doc:'docs',folder:'docs',chat:'chat',room:'memberChat',agent:'devices',automation:'automations',
        view:'issues',member:'administration',squad:'administration',skill:'administration'} as const;
      screen=tabs[kind];
    }
    navigate(screen);
    setSearchTarget(target);
    if(kind==='agent')setTeam([{page:{kind:'agent',scope:{agentId:id},cursors:['']},y:0}]);
    if(kind==='chat')setChatSession(id);
    if(kind==='room')openMemberConversation(id);
    if(kind==='command' && id==='new-issue') setCreating(true);
    if(kind==='command' && id==='new-project') setProjectPanel('create');
  }
  function openIssue(id: string, expectedProjectId?: string | null) {
    if (dispatching || project.error || id === issueId) return;
    setIssueDeletionNotice('');
    Keyboard.dismiss();
    issueBeforeRun.current = undefined;
    setIssueScope(expectedProjectId === undefined ? undefined : { projectId: expectedProjectId });
    setRelatedBack([]);
    setResourcesOpen(false);
    setReturnOffset(0);
    setRunId('');
    setIssueId(id);
    detailScroll.current?.scrollToTop();
  }

  function finishIssueDeletion(id: string, outcome: 'deleted' | 'unavailable') {
    if (id !== issueId) return;
    setIssueId('');
    setRunId('');
    setRelatedBack([]);
    setIssueScope(undefined);
    setInboxComment('');
    setResourcesOpen(false);
    setReturnOffset(0);
    issueBeforeRun.current = undefined;
    if (page > 0) changePage(0);
    if (board) setBoardPosition(undefined);
    if (directoryDestination === 'issue') {
      setDirectoryDestination(undefined);
      setTab('administration');
    }
    setIssueDeletionNotice(outcome === 'deleted' ? '议题已永久删除。' : '此议题已无法访问，列表已刷新。');
    onInvalidate();
  }

  function openRelated(id: string, expectedProjectId: string | null) {
    if (dispatching || project.error || !issueId || id === issueId) return;
    Keyboard.dismiss();
    issueBeforeRun.current = undefined;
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

  function openRun(id: string, place?: ReadingPlace) {
    if (id && (dispatching || project.error)) return;
    if (id && !runId) issueBeforeRun.current = place;
    if (!id) setReturnOffset(issueBeforeRun.current?.y ?? 0);
    setRunId(id);
    if (id) detailScroll.current?.scrollToTop();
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
    if (projectId && projectId !== issue.projectId) setProjectId(issue.projectId ?? '');
    openIssue(issue.id, issue.projectId ?? null);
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
    teamPage?.kind === 'agent-create' ? 'agent-create' :
    teamPage?.kind === 'agent-settings' ? 'agent-settings:' + teamPage.scope.agentId :
    teamPage?.kind === 'agent' ? 'agent:' + teamPage.scope.agentId :
    teamPage?.kind === 'run' ? 'team-issue:' + teamPage.target.issueId : 'team';
  const chat = tab === 'memberChat' && memberConversation && memberHeader?.id === memberConversation ? memberHeader
    : tab === 'chat' && chatSession && chatHeader?.id === chatSession ? chatHeader : undefined;
  const pageTitle = projectPanel === 'operations' ? '项目管理' : projectPanel === 'create' ? '新建项目' : projectPanel === 'settings' ? '项目设置' :
    projectPanel === 'members' ? '项目成员' : creating ? '新建议题' : tab === 'home' ? '主页' : tab === 'docs' ? '文档' : tab === 'automations' ? '自动化' :
    tab === 'usage' ? '用量看板' : tab === 'administration' ? '工作区管理' : tab === 'projects' ? '项目' :
    tab === 'search' && !issueId ? '工作区搜索' :
    tab === 'inbox' && !issueId ? '收件箱' :
    tab === 'memberChat' ? memberConversation ? chat?.title ?? '会话消息' : '成员聊天' :
    tab === 'chat' ? chatSession ? chat?.title ?? '会话消息' : '智能体聊天' :
    tab === 'devices' ? teamPage?.kind === 'agent-create' ? '新建智能体' : teamPage?.kind === 'agent-settings' ? '智能体配置' :
      teamPage?.kind === 'run' ? '运行详情' : teamPage?.kind === 'agent' ? '智能体详情' :
      teamPage ? '设备详情' : '团队' : split || !issueId ? projectId ? board ? '项目看板' : '项目议题' : '议题' :
    runId ? '运行详情' : '议题详情';
  const returningToDirectory = (directoryDestination === 'issue' && !!issueId && !runId && !relatedBack.length) ||
    (directoryDestination === 'agent' && team.length === 1 && teamPage?.kind === 'agent');
  const directSearchDetail = (searchTarget?.kind==='agent' && team.length===1 && teamPage?.kind==='agent') ||
    (searchTarget?.kind==='chat' && !!chatSession) || (searchTarget?.kind==='room' && !!memberConversation);
  const searchRootPage=!!searchTarget && (searchTarget.kind==='page'||searchTarget.kind==='view') && !projectId && !issueId && !team.length &&
    !chatSession && !memberConversation && !managedRuntime && !projectPanel;
  const backLabel = returningToDirectory ? '返回团队目录' : directSearchDetail || searchRootPage ? '返回搜索结果' : projectPanel ? '返回项目' : !issueId && projectId && !fromSearch ? '返回项目目录' : tab === 'devices' && teamPage
    ? teamPage.kind === 'run' || teamPage.kind === 'agent-settings' ? '返回智能体' : team.length > 1 ? '返回运行设备' : '返回团队'
    : runId ? '返回议题' : relatedBack.length ? '返回原议题' :
    tab === 'inbox' ? '返回收件箱' : tab === 'chat' || tab === 'memberChat' ? '返回会话列表' :
    tab === 'search' || (!issueId && fromSearch) ? '返回搜索结果' : '返回议题列表';
  const showBack = !creating && (searchRootPage || !!projectPanel || (!!projectId && !issueId) || (!!issueId && (!split || !!runId || !!relatedBack.length)) ||
    (!issueId && fromSearch) || (tab === 'devices' && !!teamPage) || (tab === 'chat' && !!chatSession) ||
    (tab === 'memberChat' && !!memberConversation));
  const projectName = project.data?.title;
  const canCreate = !creating && !projectPanel && !project.data?.archivedAt && tab === 'issues' && listVisible && !runId && projectAvailable && !project.error;
  useImperativeHandle(ref, () => ({
    back,
    navigate: (next) => { if (showingWorkspace || next !== tab) navigate(next); },
    openInbox: () => navigate('inbox'),
    createIssue: () => { Keyboard.dismiss(); setCreating(true); },
  }));
  // The scoped pages can unmount as directory access changes. The shell and account form stay mounted.
  useLayoutEffect(() => {
    onHeader({
      scope, tab, chat, title: pageTitle, projectName, backLabel: showBack ? backLabel : undefined,
      dispatching, creating, createBusy: createBusy || projectBusy, canCreate,
    });
  }, [onHeader, scope, tab, chat, pageTitle, projectName, showBack, backLabel, dispatching, creating, createBusy, projectBusy, canCreate]);

  return (
    <ReadingChoices.Provider value={readingChoices}>
      {showingWorkspace && projectPanel === 'operations' && <ProjectOperations ref={projectOperations} workspace={workspace}
        connection={connection} userId={userId} projectId={projectId} invalidation={invalidation} origin={origin} onBusy={setProjectBusy}
        onBack={() => setProjectPanel(undefined)} onChanged={onInvalidate}
        onIssue={id => {setProjectPanel(undefined); openIssue(id, projectId);}}
        onDeleted={() => {
          setProjectPanel(undefined); setProjectId(''); setBoard(false); setProjectOffsets([0]); setFromSearch(false);
          setProjectNotice('项目已永久删除。'); setTab('projects'); onInvalidate();
        }} />}
      {showingWorkspace && projectPanel === 'members' && <ProjectPeople workspace={workspace} connection={connection} userId={userId}
        projectId={projectId} invalidation={invalidation} onBusy={setProjectBusy} />}
      {showingWorkspace && (projectPanel === 'create' || projectPanel === 'settings') && <ProjectManager key={projectPanel + projectId}
        workspace={workspace} connection={connection} origin={origin} userId={userId} storageFor={storageFor} invalidation={invalidation}
        projectId={projectPanel === 'settings' ? projectId : undefined} onBusy={setProjectBusy} onBack={() => {setProjectPanel(undefined); if(searchTarget?.kind==='command' && searchTarget.id==='new-project')returnSearch();}}
        onSaved={(id, action) => {
          setProjectPanel(undefined);
          setProjectNotice({created: '项目已创建。', saved: '项目设置已保存。', archived: '项目已归档。', restored: '项目已恢复。'}[action]);
          onInvalidate();
          if (action === 'archived' || action === 'restored') {
            setProjectId(''); setBoard(false); setProjectOffsets([0]); setFromSearch(false);
            setProjectFilter({ query: '', archived: action === 'archived' }); setTab('projects');
          } else if (action === 'created') {
            setProjectOffsets([0]); setProjectFilter({ query: '', archived: false }); browseIssues(id);
          }
        }} />}
      {creating && <CreateIssueScreen scope={creationScope} initialProject={project.data} onCreated={showCreated} onBusy={setCreateBusy} />}
      {showingWorkspace && !creating && !projectPanel && !issueId && !!issueDeletionNotice &&
        <Text accessibilityLiveRegion="polite" style={styles.body}>{issueDeletionNotice}</Text>}
      <View style={[styles.workspaceBody, creating || projectPanel || !showingWorkspace ? styles.hiddenPane : undefined]}
        accessibilityElementsHidden={!showingWorkspace || creating || !!projectPanel}
        importantForAccessibility={!showingWorkspace || creating || projectPanel ? 'no-hide-descendants' : 'auto'}>
        {tab === 'home' && showingWorkspace && <WorkspaceHome ref={homeNavigation} workspace={workspace} origin={origin}
          userId={userId} connection={connection} storageFor={storageFor} invalidation={invalidation} navigate={navigate}
          onNotification={message => {
            navigate('inbox');
            if (message.issueId) {
              openIssue(message.issueId, message.projectId);
              setInboxComment(message.commentId ?? '');
            }
          }} />}
        {tab === 'docs' && <WorkspaceDocuments ref={documentNavigation} workspace={workspace} connection={connection} userId={userId}
          initialEntry={searchTarget && (searchTarget.kind==='doc'||searchTarget.kind==='folder')?{kind:searchTarget.kind,id:searchTarget.id}:undefined}
          onReturnSearch={returnSearch}
            origin={origin} invalidation={invalidation} storageFor={storageFor} />}
        {tab === 'automations' && <WorkspaceAutomations ref={automationNavigation} workspace={workspace} connection={connection} userId={userId}
          initialId={searchTarget?.kind==='automation'?searchTarget.id:undefined} initialCreate={searchTarget?.kind==='command' && searchTarget.id==='new-automation'} onReturnSearch={returnSearch}
          origin={origin} invalidation={invalidation} storageFor={storageFor} agents={devices.error ? undefined : devices.data?.agents} />}
        {tab === 'usage' && showingWorkspace && <WorkspaceUsageDashboard workspace={workspace} connection={connection} invalidation={invalidation} />}
        {(tab === 'administration' || directoryDestination) && <View style={tab === 'administration' ? styles.workspaceFrame : styles.hiddenPane}
          importantForAccessibility={tab === 'administration' ? 'auto' : 'no-hide-descendants'}>
          <WorkspaceAdministration ref={adminNavigation} workspace={workspace} connection={connection}
          initialDirectory={searchTarget && (searchTarget.kind==='member'||searchTarget.kind==='skill'||searchTarget.kind==='squad') ?
            {panel:searchTarget.kind==='member'?'members':searchTarget.kind==='skill'?'skills':'squads',id:searchTarget.id}:undefined} onReturnSearch={returnSearch}
          userId={userId} origin={origin} invalidation={invalidation} storageFor={storageFor} onChanged={onInvalidate}
          onOpenDirectoryIssue={id=>{ setDirectoryDestination('issue'); setTab('issues'); openIssue(id); }}
          onOpenDirectoryAgent={id=>{ setDirectoryDestination('agent'); setTab('devices'); setTeam([{page:{kind:'agent',scope:{agentId:id},cursors:['']},y:0}]); }}
          onSwitchWorkspace={onSwitchWorkspace} onAddWorkspace={onAddWorkspace} /></View>}
        {tab === 'projects' && <ProjectList workspace={workspace} connection={connection} userId={userId}
          notice={projectNotice} filter={projectFilter} onFilter={next => { setProjectFilter(next); setProjectNotice(''); }} onCreate={mayWriteProject ? () => setProjectPanel('create') : undefined}
          invalidation={invalidation} onSelect={id => { setProjectNotice(''); browseIssues(id); }} offsets={projectOffsets} onPage={setProjectOffsets} />}
        {(tab === 'search' || fromSearch || searchTarget) && <ScrollView ref={searchScroll} testID="workspace-search-pane"
          style={[styles.workspaceFrame, !searchVisible && styles.hiddenPane]}
          contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
          scrollEventThrottle={16} onScroll={({ nativeEvent }) => {
            if (showingWorkspace && searchVisible) {
              searchOffset.current = nativeEvent.contentOffset.y;
              if (navigation?.detail) navigation.detail.searchY = searchOffset.current;
            }
          }}>
          <WorkspaceSearch workspace={workspace} connection={connection} position={search} userId={userId} onObject={openSearchTarget}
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
            contentContainerStyle={[styles.paneContent, styles.widePane]} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            scrollEventThrottle={16} onScroll={({ nativeEvent }) => {
              if (showingWorkspace && listVisible) {
                listOffset.current = nativeEvent.contentOffset.y;
                if (navigation?.detail) navigation.detail.listY = listOffset.current;
              }
            }}>
            {projectId !== '' && <View style={styles.field}>
              {!!projectNotice && <Text accessibilityLiveRegion="polite" style={styles.body}>{projectNotice}</Text>}
              {!!project.data?.archivedAt && <Text style={styles.notice}>已归档 · 恢复项目后可继续添加议题。</Text>}
              {!!project.data?.description && <Text style={styles.body} numberOfLines={3}>{project.data.description}</Text>}
              {project.data?.issueCount !== undefined && <Text style={styles.rowCaption}>{project.data.issueCount} 项议题{project.data.issueCount > 0 && project.data.progressPercent !== undefined ? ' · 完成 ' + project.data.progressPercent + '%' : ''}</Text>}
              <View style={styles.actions}>
                {project.data && !project.error && <Button title="项目管理" secondary icon={Activity}
                  disabled={dispatching} onPress={() => setProjectPanel('operations')} />}
                {project.data && mayWriteProject && <Button title="项目设置" icon={Settings} secondary
                  disabled={dispatching || !!project.error} onPress={() => setProjectPanel('settings')} />}
                  {project.data && projectViewer.data && !projectViewer.error && <Button title="项目成员" icon={Users} secondary
                  disabled={dispatching || !!project.error} onPress={() => setProjectPanel('members')} />}
                <Button title="全部议题" icon={List} secondary disabled={dispatching} onPress={() => browseIssues('')} />
                {projectAvailable && <Button title={board ? '切换到列表' : '切换到看板'} icon={board ? List : Columns3} secondary
                  disabled={dispatching || !!project.error}
                  onPress={() => { Keyboard.dismiss(); resetListScroll(); setBoard(!board); }} />}
              </View>
              <ReadStatus {...project} label="项目" onRefresh={() => void project.refresh()} />
            </View>}
            {projectAvailable && board && projectId !== '' && <ProjectBoard key={projectId}
              userId={userId} onInvalidate={onInvalidate}
              workspace={workspace} connection={connection} projectId={projectId} invalidation={invalidation}
              position={boardPosition} onPosition={setBoardPosition}
              verifyProject={verifyBoardProject}
              disabled={dispatching || !!project.error} onIssue={openIssue} onResetScroll={resetListScroll} />}
            {projectAvailable && !board && <IssueList workspace={workspace} connection={connection} projectId={projectId}
              initialViewId={searchTarget?.kind==='view'?searchTarget.id:undefined}
              userId={userId} onInvalidate={onInvalidate}
              onOpen={openIssue} invalidation={invalidation} selectedId={issueId}
              navigationLocked={dispatching || !!project.error}
              query={query} page={page} status={status} onPage={changePage}
              onSearch={(value) => { setQuery(value); changePage(0); }}
              onStatus={(value) => { setStatus(value); changePage(0); }} />}
          </ScrollView>
        )}
        {issueId && projectAvailable && (
          <IssueDetailScroll ref={detailScroll} issueId={issueId} runId={runId} fontScale={fontScale} returnOffset={returnOffset}
            returnPlace={!runId && returnOffset ? issueBeforeRun.current : undefined}
            style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
            <IssueScreen key={issueId} workspace={workspace} connection={connection} userId={userId} issueId={issueId} fontScale={fontScale}
              projectId={issueScope ? issueScope.projectId : projectId} projectError={project.error}
              onIssueMoved={(next) => { setIssueScope({ projectId: next }); if (projectId) setProjectId(next ?? ''); }}
              onIssueDeleted={finishIssueDeletion} onDeleteBusy={setDeletingIssue}
              runId={runId} onRun={openRun} getRunPlace={(id) => detailScroll.current?.getPlace(id)}
              invalidation={invalidation} storageKey={storageKey}
              dispatchStorage={dispatchStorage} devices={devices.data} devicesFresh={!!devices.data && !devices.error}
              statusDelivery={statusDelivery}
              runJournal={runJournal} editDraftStorage={{ origin, storageFor }}
              openCommentStorage={openCommentStorage}
              setDispatching={setDispatching} onInvalidate={onInvalidate}
              discussionAnchor={tab === 'inbox' && !relatedBack.length ? inboxComment : undefined}
              resources={{ open: resourcesOpen, disabled: dispatching, onIssue: openRelated,
                toggle: () => setResourcesOpen(!resourcesOpen) }} />
          </IssueDetailScroll>
        )}
        {split && !issueId && projectAvailable && <View style={styles.emptyDetail}>
          <Text style={styles.body}>选择议题以查看详情</Text>
        </View>}
        {personalVisited.inbox && <InboxScreen workspace={workspace} connection={connection} userId={userId} notificationSetting={notificationSetting}
          invalidation={invalidation} fontScale={fontScale} visible={tab === 'inbox' && !issueId} onIssue={(notification) => {
            if (!notification.issueId) return;
            openIssue(notification.issueId, notification.projectId);
            setInboxComment(notification.commentId ?? '');
          }} />}
        {personalVisited.chat && <ChatScreen workspace={workspace} connection={connection} userId={userId}
          invalidation={invalidation} fontScale={fontScale} visible={tab === 'chat'}
          onHeader={setChatHeader} sessionId={chatSession} onOpen={setChatSession} origin={origin} storageFor={storageFor} access={chatAccess} />}
        {tab === 'memberChat' && showingWorkspace && !creating && <MemberChatScreen ref={memberNavigation}
          workspace={workspace} connection={connection} userId={userId} origin={origin} storageFor={storageFor}
          invalidation={invalidation} fontScale={fontScale} conversationId={memberConversation}
          onOpen={openMemberConversation} onHeader={setMemberHeader} />}
        {tab==='devices' && managedRuntime && showingWorkspace && <WorkspaceRuntimeManagement workspace={workspace} connection={connection} userId={userId}
          initialRuntimeId={managedRuntime} ref={runtimeManager} origin={origin} invalidation={invalidation} onBack={()=>setManagedRuntime('')} />}
        {tab === 'devices' && !managedRuntime && (showingWorkspace || (teamPage?.kind !== 'agent-settings' && teamPage?.kind !== 'agent-create')) && (
          <IssueDetailScroll ref={teamScroll} issueId={teamView}
            runId={teamPage?.kind === 'run' ? teamPage.target.id : ''} fontScale={fontScale}
            returnOffset={teamVisit?.y ?? teamCatalogY.current}
            style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
            <TeamScreen key={teamView + (teamPage?.kind === 'run' ? ':' + teamPage.target.id : '')}
              workspace={workspace} connection={connection} userId={userId} catalog={devices}
              runJournal={runJournal} origin={origin} storageFor={storageFor}
              invalidation={invalidation} page={teamPage} open={openTeam} changePage={changeTeamPage} onManageRuntime={setManagedRuntime} />
          </IssueDetailScroll>
        )}
      </View>
    </ReadingChoices.Provider>
  );
}

type AccountPane = {
  notice?: ReactNode;
  content: (returnToWorkspace: () => void, openInvitations: () => void) => ReactNode;
  onBack: () => boolean;
  onLeave: () => void;
};

export function WorkspaceScreen({ connection, userId, userEmail, origin, storageFor, navigation, onClose, account }: {
  connection: WorkspaceConnection; userId: string; userEmail?: string; origin: string; storageFor: StorageFactory;
  navigation?: WorkspaceNavigation; onClose?: () => void; account?: AccountPane;
}) {
  const { styles } = useContext(ThemeContext);
  const { width, scale, fontScale: windowFontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const fontScale = useWorkspaceFontScale(windowFontScale);
  const resolveFontSize = useMemo(createWorkspaceFontSizeResolver, [fontScale, scale]);
  const usableWidth = width - insets.left - insets.right;
  const splitWidth = minimumSplitWidth + Math.max(0, fontScale - 1) * 120;
  const layout = useSidebarLayout(usableWidth, splitWidth);
  const [overlay, setOverlay] = useState<'account' | 'picker' | 'create' | 'invitations' | undefined>(
    account && navigation?.accountOpen ? 'account' : undefined);
  const invitationReturn = useRef<'account' | 'picker' | undefined>(undefined);
  const [emptyTab, setEmptyTab] = useState<'home' | 'administration'>('home');
  const [workspaceCreateBusy, setWorkspaceCreateBusy] = useState(false);
  const accountOpen = overlay === 'account';
  const pickerOpen = overlay === 'picker';
  const workspaceActions = useRef<WorkspaceActions>(null);
  const [workspaceHeader, setWorkspaceHeader] = useState<WorkspaceHeader>();
  const [notificationDestination, setNotificationDestination] = useState('');
  const [selected, setSelected] = useState(navigation?.selected ?? '');
  const [selectionReady, setSelectionReady] = useState(navigation?.selected !== undefined);
  const [invalidation, setInvalidation] = useState(0);
  const [storageError, setStorageError] = useState(false);
  const selectionVersion = useRef(0);
  const selectionWrite = useRef(Promise.resolve());
  const chatAccess = useMemo(createChatAccess, [connection, origin, userId]);
  const selection = useMemo(() => storageFor(dispatchKey(origin, userId, '', '')), [storageFor, origin, userId]);
  const rememberWorkspace = useCallback((id: string) => {
    const version = ++selectionVersion.current;
    setStorageError(false);
    selectionWrite.current = selectionWrite.current.then(() => selection.write(id)).catch(() => {
      if (version === selectionVersion.current) setStorageError(true);
    });
  }, [selection]);
  const read = useCallback(() => listWorkspaces(connection), [connection]);
  const snapshot = useRead(read, 20_000, invalidation);
  const workspace = snapshot.data?.find((item) => item.id === selected);
  // Reuse the same object across polling so the active workspace keeps its navigation state.
  const selectedId = workspace?.id;
  const selectedSlug = workspace?.slug;
  const selectedName = workspace?.name;
  const activeWorkspace = useMemo(() => selectedId && selectedSlug && selectedName
    ? { id: selectedId, slug: selectedSlug, name: selectedName } : undefined,
  [selectedId, selectedSlug, selectedName]);
  const onInvalidate = useCallback(() => setInvalidation((value) => value + 1), []);
  useWorkspaceRealtime(connection, origin, activeWorkspace?.slug ?? '', onInvalidate);
  const notifications = useWorkspaceNotifications(connection, origin, activeWorkspace, userId, () => {
    if (activeWorkspace) setNotificationDestination(dispatchKey(origin, userId, activeWorkspace.id, activeWorkspace.slug));
  });

  useEffect(() => {
    if (navigation?.selected !== undefined) return;
    let live = true;
    const version = selectionVersion.current;
    void selection.read().then((value) => {
      if (live && version === selectionVersion.current && value) {
        if (navigation) navigation.selected = value;
        setSelected(value);
      }
    }).catch(() => { if (live && version === selectionVersion.current) setStorageError(true); })
      .finally(() => { if (live) setSelectionReady(true); });
    return () => { live = false; };
  }, [selection, navigation]);

  useEffect(() => {
    const first = snapshot.data?.[0];
    if (selectionReady && !selected && !storageError && !snapshot.error && first) {
      setSelected(first.id);
      if (navigation) navigation.selected = first.id;
      rememberWorkspace(first.id);
    }
  }, [selectionReady, selected, storageError, snapshot.data, snapshot.error, navigation, rememberWorkspace]);

  useEffect(() => {
    if (navigation && selected && !activeWorkspace && (snapshot.data || isAccessError(snapshot.error))) {
      navigation.detail = undefined;
    }
  }, [navigation, selected, snapshot.data, snapshot.error, activeWorkspace]);

  function clearOverlay() {
    if (accountOpen) account?.onLeave();
    if (navigation) navigation.accountOpen = false;
    setOverlay(undefined);
  }

  function openTab(next: WorkspaceTab) {
    if (workspaceCreateBusy) return;
    clearOverlay();
    setEmptyTab(next === 'administration' ? 'administration' : 'home');
    workspaceActions.current?.navigate(next);
  }

  function choose(id: string) {
    clearOverlay();
    setEmptyTab('home');
    workspaceActions.current?.navigate('home');
    setSelectionReady(true);
    if (id === selected && !storageError) return;
    if (id !== selected) {
      if (navigation) {
        navigation.selected = id;
        navigation.detail = undefined;
      }
      setSelected(id);
    }
    rememberWorkspace(id);
  }

  const showingWorkspace = !overlay;
  function back(): boolean {
    if (workspaceCreateBusy) return true;
    if (overlay === 'invitations') {
      setOverlay(invitationReturn.current);
      return true;
    }
    if (accountOpen) {
      if (account?.onBack()) return true;
      openTab('home');
      return true;
    }
    if (overlay) {
      openTab('administration');
      return true;
    }
    if (activeWorkspace) return workspaceActions.current?.back() ?? false;
    if (emptyTab === 'home') return false;
    setEmptyTab('home');
    return true;
  }

  const scope = activeWorkspace && dispatchKey(origin, userId, activeWorkspace.id, activeWorkspace.slug);
  const header = scope && workspaceHeader?.scope === scope ? workspaceHeader : undefined;
  useEffect(() => {
    if (!notificationDestination) return;
    if (scope !== notificationDestination) { setNotificationDestination(''); return; }
    if (!header || header.creating || header.dispatching || workspaceCreateBusy || !workspaceActions.current) return;
    clearOverlay();
    workspaceActions.current.openInbox();
    setNotificationDestination('');
    onInvalidate();
  }, [notificationDestination, scope, header, onInvalidate, workspaceCreateBusy]);
  const openWorkspacePicker = () => setOverlay('picker');
  const openWorkspaceCreate = () => setOverlay('create');
  const openInvitations = () => {
    invitationReturn.current = accountOpen ? 'account' : pickerOpen ? 'picker' : undefined;
    setOverlay('invitations');
  };
  const shell = {
    layout, accountOpen, pickerOpen: !!overlay && !accountOpen, hasWorkspace: !!activeWorkspace,
    onAccount: () => {
      if (!account) { onClose?.(); return; }
      if (navigation) navigation.accountOpen = true;
      setOverlay('account');
    },
  };
  const pageContent = accountOpen ? account?.content(() => openTab('home'), openInvitations) : overlay === 'invitations' ? (
    <WorkspaceInvitationInbox key={origin + '/' + userId} connection={connection} userId={userId} email={userEmail}
      onBack={back} onBusy={setWorkspaceCreateBusy} openAccepted={async (id, current) => {
        const result = await snapshot.refresh();
        if (!current() || !result || !('data' in result) || !result.data.some(item => item.id === id)) return false;
        choose(id);
        return true;
      }} />
  ) : overlay === 'create' ? (
    <WorkspaceCreateScreen connection={connection} origin={origin} userId={userId} storageFor={storageFor}
      onBusy={setWorkspaceCreateBusy} onCancel={back} onCreated={created => {
        setWorkspaceCreateBusy(false);
        choose(created.id);
        void snapshot.refresh();
      }} />
  ) : pickerOpen ? (
    <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
      <View style={styles.actions}>
        <Button title="返回工作区管理" secondary onPress={back} />
        <Button title="收到的工作区邀请" secondary onPress={openInvitations} />
      </View>
      <ReadStatus {...snapshot} onRefresh={() => void snapshot.refresh()} />
      {selected && snapshot.data && !workspace && <Text accessibilityRole="alert" style={styles.notice}>
        当前账号无权访问，或资源已移除。
      </Text>}
      {snapshot.data?.length === 0 && <EmptyState>当前账号暂无可访问的工作区。</EmptyState>}
      {!!snapshot.data?.length && <View style={styles.rowGroup}>
        {snapshot.data.map((item) => <ActionPressable key={item.id} accessibilityRole="button"
          accessibilityLabel={item.name} accessibilityState={{ selected: item.id === selected, disabled: !!snapshot.error }}
          disabled={!!snapshot.error} onPress={() => choose(item.id)}
          style={({ pressed }) => [styles.listRow, item.id === selected && styles.selectedRow,
            pressed && styles.navigationPressed, !!snapshot.error && styles.disabled]}>
          <Text style={styles.rowTitle}>{item.name}</Text>
        </ActionPressable>)}
      </View>}
    </ScrollView>
  ) : !activeWorkspace && (
    <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane]}>
      <ReadStatus {...snapshot} label="工作区" onRefresh={() => void snapshot.refresh()} />
      {selected && snapshot.data && !workspace && <Text accessibilityRole="alert" style={styles.notice}>
        当前账号无权访问，或资源已移除。
      </Text>}
      {snapshot.data?.length === 0 && <EmptyState>当前账号暂无可访问的工作区。</EmptyState>}
      {emptyTab === 'administration' ? <WorkspaceManagementTiles onSwitchWorkspace={openWorkspacePicker}
        onAddWorkspace={openWorkspaceCreate} /> : <Button title="打开工作区管理" secondary onPress={() => openTab('administration')} />}
      <Button title="收到的工作区邀请" secondary onPress={openInvitations} />
    </ScrollView>
  );
  const visibleTab = activeWorkspace ? header?.tab : emptyTab;
  const title = accountOpen ? '你的账号' : pickerOpen ? '选择工作区' : overlay === 'invitations' ? '工作区邀请' : overlay === 'create' ? '添加工作区' :
    activeWorkspace ? header?.title ?? '主页' : emptyTab === 'administration' ? '工作区管理' : '主页';

  return (
    <WorkspaceFontSizeContext.Provider value={resolveFontSize}>
      <View style={styles.workspaceFrame}>
        {account?.notice}
        {notificationDestination && header?.creating && <Text style={styles.body} accessibilityLiveRegion="polite">完成议题编辑后将打开收件箱提醒。</Text>}
        {storageError && <Text accessibilityRole="alert" style={styles.notice}>无法读取或保存上次选择的工作区。</Text>}
        <NavigationShell navigation={shell} title={title}
          workspaceName={activeWorkspace?.name} projectName={showingWorkspace ? header?.projectName : undefined}
          tab={visibleTab} locked={header?.dispatching || header?.createBusy || workspaceCreateBusy} onBack={back}
          onNavigate={openTab}
          chat={showingWorkspace && (header?.tab === 'chat' || header?.tab === 'memberChat') && header.backLabel ? {
            back: <IconButton label={header.backLabel} icon={ArrowLeft} onPress={back} />,
            status: header.chat?.status, refresh: header.chat?.refresh,
            compact: usableWidth < 560 || fontScale > 1.4,
          } : undefined}
          leading={showingWorkspace && header?.creating ?
            <IconButton label="关闭新建议题" icon={X} onPress={back} disabled={header.createBusy} /> : undefined}
          actions={<>
            {showingWorkspace && header?.canCreate && <IconButton label="新建议题" icon={Plus} disabled={header.dispatching}
              onPress={() => workspaceActions.current?.createIssue()} />}
            {showingWorkspace && header?.backLabel && header.tab !== 'chat' && header.tab !== 'memberChat' && <IconButton
              label={header.backLabel} icon={ArrowLeft} disabled={header.dispatching || header.createBusy} onPress={back} />}
            {(accountOpen || (showingWorkspace && visibleTab && visibleTab !== 'home' && !header?.creating && !header?.backLabel)) &&
              <IconButton label="返回" icon={ArrowLeft} disabled={header?.dispatching} onPress={back} />}
          </>}>
          <WorkspaceIssuePreferences key={scope || 'none'} scope={scope || 'none'} workspace={activeWorkspace?.name || ''} storageFor={storageFor}>
          {pageContent}
          {activeWorkspace && scope && <WorkspaceHub key={scope} ref={workspaceActions} scope={scope} initialTab={emptyTab}
            showingWorkspace={showingWorkspace} onHeader={setWorkspaceHeader} notificationSetting={<WorkspaceNotificationSetting state={notifications} />}
            workspace={activeWorkspace} connection={connection} origin={origin} userId={userId}
            storageFor={storageFor} chatAccess={chatAccess(activeWorkspace.id)} navigation={navigation} fontScale={fontScale}
            onSwitchWorkspace={openWorkspacePicker} onAddWorkspace={openWorkspaceCreate}
            contentWidth={usableWidth - (layout.docked ? sidebarWidth : 0)} splitWidth={splitWidth}
            invalidation={invalidation} onInvalidate={onInvalidate} />}
          </WorkspaceIssuePreferences>
        </NavigationShell>
      </View>
    </WorkspaceFontSizeContext.Provider>
  );
}
