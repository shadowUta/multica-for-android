import { afterEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, View, type GestureResponderEvent } from 'react-native';
import { AuthError } from '../src/auth';
import { NavigationShell } from '../src/NavigationShell';
import { WorkspaceHome } from '../src/WorkspaceHome';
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
