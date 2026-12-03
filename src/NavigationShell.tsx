import {
  useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode,
} from 'react';
import {
  AccessibilityInfo, BackHandler, Keyboard, Modal, Pressable, ScrollView, View, type GestureResponderEvent,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { LucideIcon } from 'lucide-react-native';
import RefreshCw from 'lucide-react-native/icons/refresh-cw';
import Folder from 'lucide-react-native/icons/folder';
import Inbox from 'lucide-react-native/icons/inbox';
import House from 'lucide-react-native/icons/house';
import ListTodo from 'lucide-react-native/icons/list-todo';
import Menu from 'lucide-react-native/icons/menu';
import MessageSquare from 'lucide-react-native/icons/message-square';
import MessagesSquare from 'lucide-react-native/icons/messages-square';
import PanelLeftClose from 'lucide-react-native/icons/panel-left-close';
import PanelLeftOpen from 'lucide-react-native/icons/panel-left-open';
import Search from 'lucide-react-native/icons/search';
import Settings from 'lucide-react-native/icons/settings';
import BookOpen from 'lucide-react-native/icons/book-open';
import Workflow from 'lucide-react-native/icons/workflow';
import ChartColumnIncreasing from 'lucide-react-native/icons/chart-column-increasing';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import Users from 'lucide-react-native/icons/users';
import X from 'lucide-react-native/icons/x';
import { ActionPressable, IconButton, Text, ThemeContext, UiIcon } from './controls';
import { handOffSidebarFocus, restoreScreenReaderFocus, setDrawerGestureArea } from './sidebarFocus';
import {useNavigationShortcuts} from './KeyboardPreferences';

export type WorkspaceTab = 'home' | 'devices' | 'issues' | 'projects' | 'search' | 'inbox' | 'chat' | 'memberChat' | 'docs' | 'automations' | 'usage' | 'administration';
export const sidebarWidth = 240;

export function useSidebarLayout(usableWidth: number, splitWidth: number) {
  const [preference, setPreference] = useState<boolean>();
  const canDock = usableWidth >= 840;
  const docked = canDock && (preference ?? usableWidth >= splitWidth + sidebarWidth);
  return { canDock, docked, toggle: () => setPreference(!docked) };
}

const workLinks = [
  { tab: 'search', title: '工作区搜索', icon: Search },
  { tab: 'projects', title: '项目', icon: Folder },
  { tab: 'issues', title: '议题', icon: ListTodo },
  { tab: 'docs', title: '文档', icon: BookOpen },
  { tab: 'inbox', title: '收件箱', icon: Inbox },
] as const;
const collaborationLinks = [
  { tab: 'memberChat', title: '成员聊天', icon: MessagesSquare },
  { tab: 'chat', title: '智能体聊天', icon: MessageSquare },
  { tab: 'devices', title: '团队', icon: Users },
  { tab: 'automations', title: '自动化', icon: Workflow },
  { tab: 'usage', title: '用量看板', icon: ChartColumnIncreasing },
  { tab: 'administration', title: '工作区管理', icon: SlidersHorizontal },
] as const;
export const workspaceDestinations = [...workLinks, ...collaborationLinks];

function NavigationRow({ title, icon, selected, disabled, onPress }: {
  title: string; icon: LucideIcon; selected?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  return (
    <ActionPressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected, disabled }}
      onPress={onPress} disabled={disabled}
      style={({ pressed }) => [styles.navigationRow, selected && styles.navigationSelected,
        pressed && styles.navigationPressed, disabled && styles.disabled]}>
      <UiIcon icon={icon} color={selected ? colors.focus : colors.muted} />
      <Text style={styles.navigationTitle}>{title}</Text>
    </ActionPressable>
  );
}

export type ShellNavigation = {
  layout: ReturnType<typeof useSidebarLayout>;
  onAccount: () => void;
  accountOpen: boolean;
  pickerOpen: boolean;
  hasWorkspace: boolean;
};

export function NavigationShell({
  navigation, title, workspaceName, projectName, tab, onNavigate, onBack, locked = false,
  leading, actions, children, chat,
}: {
  navigation: ShellNavigation; title: string; workspaceName?: string; projectName?: string;
  tab?: WorkspaceTab; onNavigate?: (tab: WorkspaceTab) => void; onBack: () => boolean;
  chat?: { back: ReactNode; status?: string; refresh?: () => void; compact: boolean };
  locked?: boolean; leading?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  const { styles } = useContext(ThemeContext);
  const { layout: { canDock, docked, toggle }, onAccount, accountOpen, pickerOpen, hasWorkspace } = navigation;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [keepSidebar, setKeepSidebar] = useState(docked);
  const menuButton = useRef<View>(null);
  const sidebar = useRef<View>(null);
  const closeButton = useRef<View>(null);
  const shellView = useRef<View>(null);
  const touchStart = useRef<{ x: number; y: number } | undefined>(undefined);
  const canSwipe = !locked && !docked && !drawerOpen && !leading;
  useNavigationShortcuts(hasWorkspace && !locked && !leading && !drawerOpen && !pickerOpen,tab=>onNavigate?.(tab));

  useLayoutEffect(() => {
    if (shellView.current) setDrawerGestureArea(shellView.current, canSwipe);
    touchStart.current = undefined;
  }, [canSwipe]);

  function trackStart({ nativeEvent }: GestureResponderEvent) {
    touchStart.current = canSwipe && nativeEvent.pageX <= 36 && nativeEvent.touches.length === 1
      ? { x: nativeEvent.pageX, y: nativeEvent.pageY } : undefined;
    return false;
  }

  function trackMove({ nativeEvent }: GestureResponderEvent) {
    const start = touchStart.current;
    if (!start || !canSwipe) return false;
    const dx = nativeEvent.pageX - start.x;
    const dy = Math.abs(nativeEvent.pageY - start.y);
    if (nativeEvent.touches.length !== 1 || dx < -8 || (dy >= 10 && dy >= Math.max(0, dx))) {
      touchStart.current = undefined;
      return false;
    }
    return dx >= 16 && dx > dy * 1.6;
  }

  function openFromSwipe({ nativeEvent }: GestureResponderEvent) {
    const start = touchStart.current;
    touchStart.current = undefined;
    if (!start || !canSwipe) return;
    const dx = nativeEvent.pageX - start.x;
    if (dx < 54 || dx <= Math.abs(nativeEvent.pageY - start.y) * 1.6) return;
    Keyboard.dismiss();
    if (canDock) toggle();
    else setDrawerOpen(true);
  }

  useLayoutEffect(() => {
    if (docked) {
      setKeepSidebar(true);
      return;
    }
    if (!keepSidebar) return;
    let current = true;
    const remove = () => { if (current) setKeepSidebar(false); };
    const handoff = sidebar.current && menuButton.current && handOffSidebarFocus(sidebar.current, menuButton.current);
    if (handoff) void handoff.then(remove, remove);
    else remove();
    return () => { current = false; };
  }, [docked, keepSidebar]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    if (menuButton.current) restoreScreenReaderFocus(menuButton.current);
  }, []);
  const backAction = useRef(onBack);
  useLayoutEffect(() => {
    backAction.current = drawerOpen ? () => { closeDrawer(); return true; } : onBack;
  }, [drawerOpen, closeDrawer, onBack]);

  useEffect(() => {
    if (canDock && drawerOpen) closeDrawer();
  }, [canDock, drawerOpen, closeDrawer]);

  useEffect(() => {
    // Android dispatches in reverse subscription order. Refreshing this shell must leave local controls first.
    const listener = BackHandler.addEventListener('hardwareBackPress', () => backAction.current());
    return () => listener.remove();
  }, []);

  function select(action: () => void) {
    Keyboard.dismiss();
    action();
    if (drawerOpen) closeDrawer();
  }

  const renderLink = ({ tab: next, title, icon }: (typeof workLinks | typeof collaborationLinks)[number]) =>
    <NavigationRow key={next} title={title} icon={icon} selected={!accountOpen && !pickerOpen && next === tab}
      disabled={locked || !onNavigate || (!hasWorkspace && next !== 'administration')} onPress={() => select(() => onNavigate?.(next))} />;
  const links = (
    <ScrollView contentContainerStyle={styles.drawerContent} keyboardShouldPersistTaps="handled">
      {chat?.compact && chat.refresh && <NavigationRow title="刷新消息" icon={RefreshCw}
        onPress={() => { if (chat.refresh) select(chat.refresh); }} />}
      <NavigationRow title="主页" icon={House} selected={!pickerOpen && !accountOpen && tab === 'home'} disabled={locked}
        onPress={() => select(() => onNavigate?.('home'))} />
      <View style={styles.drawerGroup}>
        <Text accessibilityRole="header" style={styles.navigationGroupLabel}>工作</Text>
        {workLinks.map(renderLink)}
      </View>
      <View style={styles.drawerGroup}>{collaborationLinks.map(renderLink)}</View>
      <View style={styles.drawerGroup}>
        <NavigationRow title="账号与设置" icon={Settings} selected={accountOpen} disabled={locked}
          onPress={() => select(onAccount)} />
      </View>
    </ScrollView>
  );
  const context = [workspaceName, projectName].filter(Boolean).join(' · ');
  const menuLabel = canDock ? (docked ? '收起侧栏' : '展开侧栏') : '打开导航';
  const menu = <IconButton ref={menuButton} testID="workspace-menu" label={menuLabel}
    icon={canDock ? docked ? PanelLeftClose : PanelLeftOpen : Menu}
    expanded={drawerOpen || docked} disabled={locked}
    onPress={() => {
      Keyboard.dismiss();
      if (canDock) toggle();
      else setDrawerOpen(true);
    }} />;
  return (
    <View style={styles.workspaceFrame} testID="workspace-hub" ref={shellView} collapsable={false}
      onLayout={() => { if (shellView.current) setDrawerGestureArea(shellView.current, canSwipe); }}
      onStartShouldSetResponderCapture={trackStart} onMoveShouldSetResponderCapture={trackMove}
      onResponderRelease={openFromSwipe} onResponderTerminate={() => { touchStart.current = undefined; }}>
      <View style={styles.workspaceFrame} accessibilityElementsHidden={drawerOpen}
        importantForAccessibility={drawerOpen ? 'no-hide-descendants' : 'auto'}>
        <View style={[styles.workspaceHeader, chat && { paddingVertical: chat.status ? 2 : 0 }]}>
          {chat?.back ?? leading ?? menu}
          {chat ? (
            <View style={styles.headerText}>
              <Text accessibilityRole="header" style={styles.workspaceTitle} numberOfLines={1}>{title}</Text>
              {chat.status && <Text style={styles.headerSubtitle} numberOfLines={1}>{chat.status}</Text>}
            </View>
          ) : (
          <View style={styles.headerText}>
            <Text accessibilityRole="header" style={styles.workspaceTitle}>{title}</Text>
            {!!context && <Text style={styles.headerSubtitle} numberOfLines={3}>{context}</Text>}
          </View>
          )}
          {chat && !chat.compact && chat.refresh && <IconButton label="刷新消息" icon={RefreshCw} onPress={chat.refresh} />}
          {chat && menu}
          {actions}
        </View>
        <View style={styles.workspaceBody}>
          {(docked || keepSidebar) && !leading && <View ref={sidebar} collapsable={false} testID="workspace-sidebar"
            style={[styles.sidebar, { width: sidebarWidth }]}>{links}</View>}
          {children}
        </View>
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
                <Text accessibilityRole="header" style={styles.workspaceTitle}>{workspaceName ?? 'Multica'}</Text>
              </View>
              <IconButton ref={closeButton} label="关闭导航" icon={X} onPress={closeDrawer} />
            </View>
            {links}
          </SafeAreaView>
        </SafeAreaProvider>
      </Modal>
    </View>
  );
}
