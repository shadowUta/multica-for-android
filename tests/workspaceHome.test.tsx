import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, ScrollView, View, type GestureResponderEvent } from 'react-native';
import { AuthError } from '../src/auth';
import { NavigationShell, workspaceDestinations } from '../src/NavigationShell';
import { WorkspaceHome } from '../src/WorkspaceHome';
import { HomeShortcutEditor } from '../src/HomeShortcutEditor';
import type { SessionStorage } from '../src/session';
import type { WorkspaceConnection } from '../src/workspaces';

const active = AppState.currentState;
afterEach(() => { AppState.currentState = active; });
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaProvider: View, SafeAreaView: View };
});

test('home links the latest scoped notifications and stores shortcut changes separately for each workspace and account', async () => {
  AppState.currentState = 'active';
  const values = new Map<string, string>();
  const storageFor = (key: string): SessionStorage => ({
    read: async () => values.get(key) ?? null,
    write: async value => { values.set(key, value); },
  });
  let readable = true;
  const navigate = jest.fn();
  const onNotification = jest.fn();
  function home(id: string, userId: string) {
    const connection = {
      request: async (path: string, _method: string, slug?: string) => {
        expect(slug).toBe(id);
        if (!readable) throw new AuthError('forbidden');
        if (path === '/api/inbox/unread-count') return { count: 4 };
        return [1, 3, 2, 4].map(day => ({
          id: `notice-${day}`, workspace_id: id, recipient_type: 'member', recipient_id: userId,
          archived: false, title: `${id}-${userId}-${day}`, read: false, created_at: `2026-12-0${day}T17:30:00Z`,
        }));
      },
    } as WorkspaceConnection;
    return <View><WorkspaceHome key={id + userId} workspace={{ id, slug: id, name: id }} origin="https://home.example.test"
      userId={userId} connection={connection} storageFor={storageFor} invalidation={0}
      navigate={navigate} onNotification={onNotification} /></View>;
  }
  const app = render(home('alpha', 'alice'));
  const click = async (label: string) => {
    const button = await app.findByRole('button', { name: label });
    await act(async () => fireEvent.press(button));
  };
  await app.findByText('4 条未读');
  expect(app.queryByText('alpha-alice-1')).toBeNull();
  await click('未读，alpha-alice-4');
  expect(onNotification).toHaveBeenCalledWith(expect.objectContaining({ id: 'notice-4' }));
  await click('编辑快捷卡片');
  await click('移除项目');
  await click('添加文档');
  await click('完成编辑');
  await click('打开文档');
  expect(navigate).toHaveBeenCalledWith('docs');
  expect(app.queryByLabelText('打开项目')).toBeNull();
  await waitFor(() => expect([...values.values()]).toHaveLength(1));
  for (const [id, userId] of [['beta', 'alice'], ['alpha', 'bob']]) {
    app.rerender(home(id, userId));
    await app.findByLabelText('打开项目');
    expect(app.queryByLabelText('打开文档')).toBeNull();
    expect(app.queryByText('alpha-alice-4')).toBeNull();
  }
  app.rerender(home('alpha', 'alice'));
  await app.findByLabelText('打开文档');
  await app.findByText('alpha-alice-4');
  readable = false;
  await click('刷新收件摘要');
  await waitFor(() => expect(app.queryByText('alpha-alice-4')).toBeNull());
  expect(app.queryByText('4 条未读')).toBeNull();
});

test('only a deliberate rightward swipe from the left edge opens navigation', () => {
  const app = render(<NavigationShell title="主页" tab="home" onNavigate={jest.fn()} onBack={() => false}
    navigation={{ accountOpen: false, pickerOpen: false, hasWorkspace: true, onAccount: jest.fn(),
      layout: { docked: false, canDock: false, toggle: jest.fn() } }}>{null}</NavigationShell>);
  const shell = app.getByTestId('workspace-hub');
  const point = (x: number, y: number) => ({ nativeEvent: { pageX: x, pageY: y, touches: [{}] } } as GestureResponderEvent);
  function swipe(x: number, y: number, dx: number, dy: number) {
    shell.props.onStartShouldSetResponderCapture(point(x, y));
    const acquired = shell.props.onMoveShouldSetResponderCapture(point(x + dx, y + dy));
    if (acquired) act(() => shell.props.onResponderRelease(point(x + dx, y + dy)));
  }
  swipe(8, 400, 10, 100);
  swipe(80, 400, 85, 1);
  swipe(8, 400, 32, 1);
  expect(app.queryByLabelText('关闭导航')).toBeNull();
  swipe(8, 400, 82, 5);
  expect(app.getByLabelText('关闭导航')).toBeVisible();
});

const point = (y: number, x = 250, fingers = 1) => ({
  nativeEvent: { pageY: y, pageX: x, touches: Array(fingers).fill({}) },
});
const frame = (y: number) => ({ nativeEvent: { layout: { x: 0, y, width: 320, height: 48 } } });

test('dragging a shortcut commits its new position on release and restores the same order after reopening', async () => {
  AppState.currentState = 'active';
  let saved: string | null = null;
  const storage: SessionStorage = { read: async () => saved, write: async value => { saved = value; } };
  const connection = { request: async (path: string) => path.endsWith('/unread-count') ? { count: 0 } : [] } as WorkspaceConnection;
  const view = <WorkspaceHome workspace={{ id: 'alpha', slug: 'alpha', name: 'Alpha' }} origin="https://home.example.test"
    userId="alice" storageFor={() => storage} connection={connection} navigate={jest.fn()} onNotification={jest.fn()} invalidation={0} />;
  const app = render(view);
  fireEvent.press(await app.findByLabelText('编辑快捷卡片'));
  const ids = ['issues', 'projects', 'memberChat'];
  ids.forEach((id, i) => fireEvent(app.getByTestId('shortcut-row-' + id), 'layout', frame(56 * i)));
  const handle = app.getByLabelText('调整议题顺序');
  expect(handle.props.onStartShouldSetResponder(point(80, 15))).toBe(false);
  expect(handle.props.onStartShouldSetResponder(point(80))).toBe(true);
  act(() => { handle.props.onResponderGrant(point(80)); });
  act(() => { handle.props.onResponderMove(point(200)); });
  expect(app.getByTestId('home-scroll').props.scrollEnabled).toBe(false);
  expect(saved).toBeNull();
  act(() => { handle.props.onResponderTerminate(); });
  expect(app.getByTestId('home-scroll').props.scrollEnabled).toBe(true);
  expect(saved).toBeNull();
  act(() => { handle.props.onResponderGrant(point(80)); });
  act(() => { handle.props.onResponderMove(point(200)); });
  act(() => { handle.props.onResponderRelease(point(200, 250, 0)); });
  await waitFor(() => expect(JSON.parse(saved!).fields.shortcuts).toBe('projects,memberChat,issues'));
  expect(app.getByTestId('home-scroll').props.scrollEnabled).toBe(true);
  expect(app.getByRole('button', { name: '移除成员聊天' })).toBeVisible();
  expect(app.queryByText('移除成员聊天')).toBeNull();
  app.unmount();
  const reopened = render(view);
  await waitFor(() => expect(reopened.getAllByRole('button', { name: /^打开/ }).map(n => n.props.accessibilityLabel))
    .toEqual(['打开项目', '打开成员聊天', '打开议题']));
  fireEvent.press(reopened.getByLabelText('编辑快捷卡片'));
  const first = reopened.getByRole('adjustable', { name: '调整项目顺序' });
  expect(first.props.accessibilityActions.map((a: { name: string }) => a.name)).toEqual(['increment']);
  act(() => { first.props.onAccessibilityAction({ nativeEvent: { actionName: 'increment' } }); });
  await waitFor(() => expect(JSON.parse(saved!).fields.shortcuts).toBe('memberChat,projects,issues'));
  const last = reopened.getByRole('adjustable', { name: '调整议题顺序' });
  expect(last.props.accessibilityValue.now).toBe(3);
  act(() => { last.props.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } }); });
  await waitFor(() => expect(JSON.parse(saved!).fields.shortcuts).toBe('memberChat,issues,projects'));
});

test('dragging near the scroll boundary moves through offscreen rows and two fingers cancel the gesture', () => {
  jest.useFakeTimers();
  try {
    const selected = workspaceDestinations.slice(0, 7);
    const metrics = { current: { height: 260, offset: 0, contentHeight: 700 } };
    const scrollTo = jest.fn();
    const scroll = { current: { scrollTo, getNativeScrollRef: () => ({
      measureInWindow: (cb: (x: number, y: number) => void) => cb(0, 40),
    }) } as unknown as ScrollView };
    const reorder = jest.fn();
    const app = render(<HomeShortcutEditor selected={selected} reorder={reorder} remove={jest.fn()}
      metrics={metrics} scroll={scroll} onDragging={jest.fn()} />);
    selected.forEach((item, index) => fireEvent(app.getByTestId('shortcut-row-' + item.tab), 'layout', frame(index * 56)));
    const handle = app.getByLabelText('调整' + selected[0].title + '顺序');
    act(() => { handle.props.onResponderGrant(point(64)); });
    act(() => { handle.props.onResponderMove(point(285)); });
    act(() => jest.advanceTimersByTime(500));
    expect(scrollTo).toHaveBeenCalled();
    act(() => { handle.props.onResponderRelease(point(285, 250, 0)); });
    expect(reorder).toHaveBeenCalledWith([...selected.slice(1), selected[0]].map(item => item.tab));
    act(() => { handle.props.onResponderGrant(point(120)); });
    act(() => { handle.props.onResponderMove(point(180, 250, 2)); });
    act(() => { handle.props.onResponderRelease(point(210, 250, 0)); });
    expect(reorder).toHaveBeenCalledTimes(1);
    app.unmount();
  } finally { jest.useRealTimers(); }
});
