import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { requireNativeModule } from 'expo';
import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import React from 'react';
import { AppState, BackHandler, Dimensions, Platform, useColorScheme, type View } from 'react-native';
import App from '../src/App';
import config from '../app.json';
import { AuthError } from '../src/auth';
import { dispatchKey } from '../src/dispatch';
import { IssueScreen } from '../src/IssueScreen';
import * as sidebarFocus from '../src/sidebarFocus';
import * as workspaceFontScale from '../src/useWorkspaceFontScale';
import { WorkspaceScreen } from '../src/WorkspaceScreen';

jest.mock('expo', () => ({ requireNativeModule: jest.fn() }));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaProvider: View, SafeAreaView: View, useSafeAreaInsets: () => ({ left: 0, right: 0, top: 0, bottom: 0 }) };
});

const origin = 'https://first.example.test';
const email = 'first@example.test';
const account = { id: 'account-1', email, name: 'Test Account' };
const fetchMock = jest.mocked(expoFetch);
const getItem = jest.mocked(getItemAsync);
const setItem = jest.mocked(setItemAsync);
const appStateDescriptor = Object.getOwnPropertyDescriptor(AppState, 'currentState');

test('returns from member issues and owned agents to the same directory profile with Android Back',async()=>{
  Object.defineProperty(AppState,'currentState',{configurable:true,value:'active'});
  const workspace={id:'directory',slug:'directory',name:'Directory workspace'};
  const member={id:'membership',workspace_id:workspace.id,user_id:account.id,name:'Alice',email:'alice@example.test',role:'owner'};
  const issue={id:'directory-issue',workspace_id:workspace.id,identifier:'DIR-1',title:'Directory task',status:'todo',
    assignee_id:account.id,assignee_type:'member'};
  const agent={id:'directory-agent',workspace_id:workspace.id,owner_id:account.id,name:'Directory helper',permission_mode:'private',
    invocation_targets:[],runtime_bound:false,archived_at:null};
  const back=jest.spyOn(BackHandler,'addEventListener');
  const request=async(path:string)=>{
    if(path==='/api/workspaces')return [workspace];
    if(path.endsWith('/members'))return [member];
    if(path==='/api/agents')return [agent];
    if(path==='/api/agents/'+agent.id)return agent;
    if(path==='/api/issues/'+issue.id)return issue;
    if(path.startsWith('/api/issues?'))return {issues:[issue],total:1};
    if(path.includes('/notifications'))return {notifications:[],total:0};
    if(path==='/api/issue-statuses')return {statuses:[{key:'todo',name:'待处理'}]};
    return [];
  };
  render(<WorkspaceScreen userId={account.id} origin={origin} connection={{request,authenticateSocket(){},
    downloadAttachment:async()=>new Uint8Array(),downloadAttachmentFile:async()=>{throw Error();}}}
    storageFor={()=>({read:async()=>null,write:async()=>{}})} onClose={()=>{}}/>);
  const press=async(name:string)=>fireEvent.press(await screen.findByRole('button',{name}));
  const pop=()=>act(()=>{expect(back.mock.calls.at(-1)?.[1]({} as never)).toBe(true);});
  await screen.findByText(workspace.name);
  await press('打开导航'); await press('工作区管理'); await press('成员与角色'); await press('查看 Alice 的资料');
  await press(issue.title);
  expect(await screen.findByRole('header',{name:issue.title})).toBeVisible();
  pop();
  expect(await screen.findByText(member.email)).toBeVisible();
  await press(agent.name);
  expect(await screen.findByRole('header',{name:agent.name})).toBeVisible();
  pop();
  expect(await screen.findByText(member.email)).toBeVisible();
  pop();
  expect(await screen.findByRole('button',{name:'查看 Alice 的资料'})).toBeVisible();
});

function reply(data: object, status = 200) {
  return {
    status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(data),
  } as Awaited<ReturnType<typeof expoFetch>>;
}

beforeEach(() => {
  jest.mocked(useColorScheme).mockReturnValue('light');
  fetchMock.mockReset();
  getItem.mockReset();
  setItem.mockReset();
  getItem.mockImplementation(async (key) => key === 'multica.preview.session.v1' ? JSON.stringify({ origin }) : null);
  setItem.mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  if (appStateDescriptor) Object.defineProperty(AppState, 'currentState', appStateDescriptor);
});

test.each<{ mode: 'light' | 'dark'; backgroundColor: string; errorColor: string }>([
  { mode: 'light', backgroundColor: '#ffffff', errorColor: '#9f2028' },
  { mode: 'dark', backgroundColor: '#0a0a0a', errorColor: '#ffb1b9' },
])('supports $mode mode and a narrow, keyboard-sized viewport', async ({ mode, backgroundColor, errorColor }) => {
  jest.mocked(useColorScheme).mockReturnValue(mode);
  const window = Dimensions.get('window');
  jest.spyOn(Dimensions, 'get').mockReturnValue({ ...window, width: 320, height: 400 });
  getItem.mockResolvedValue(null);
  render(<App />);

  await screen.findByRole('header', { name: '连接服务' });
  expect(screen.getByTestId('preview-root')).toHaveStyle({ backgroundColor });
  expect(screen.getByTestId('preview-content')).toHaveStyle({ paddingTop: 12 });
  expect(screen.getByTestId('preview-scroll')).toHaveProp('keyboardShouldPersistTaps', 'handled');
  expect(screen.getByTestId('preview-scroll')).toHaveProp('scrollsChildToFocus', true);
  const input = screen.getByLabelText('Multica 服务地址');
  fireEvent(input, 'focus');
  expect(screen.getByLabelText('Multica 服务地址')).toHaveStyle({ borderWidth: 2 });
  fireEvent.changeText(input, 'http://first.example.test');
  fireEvent.press(screen.getByRole('button', { name: '保存服务地址' }));
  expect(await screen.findByRole('alert')).toHaveStyle({ color: errorColor });
  expect(setItem).not.toHaveBeenCalled();
});

test('system Back closes the service editor without applying changes and leaves the OTP step', async () => {
  const back = jest.spyOn(BackHandler, 'addEventListener');
  const event = { type: 'hardwareBackPress', timeStamp: 0 };
  render(<App />);
  await screen.findByRole('header', { name: '邮箱登录' });
  fireEvent.press(screen.getByRole('button', { name: '更改' }));
  fireEvent.changeText(screen.getByLabelText('Multica 服务地址'), 'https://other.example.test');
  act(() => { expect(back.mock.calls.at(-1)?.[1](event)).toBe(true); });
  expect(screen.getByText(origin)).toBeOnTheScreen();
  expect(setItem).not.toHaveBeenCalled();

  fireEvent.changeText(screen.getByLabelText('邮箱'), email);
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '001234');
  act(() => { expect(back.mock.calls.at(-1)?.[1](event)).toBe(true); });
  expect(screen.getByLabelText('邮箱')).toHaveDisplayValue(email);
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  expect(screen.getByLabelText('邮箱验证码')).toHaveDisplayValue('');
});

async function selectNav(name: string) {
  const menu = screen.queryByRole('button', { name: '打开导航' });
  if (menu) fireEvent.press(menu);
  fireEvent.press(await screen.findByRole('button', { name }));
}

async function openLogin() {
  render(<App />);
  await screen.findByRole('header', { name: '邮箱登录' });
  fireEvent.changeText(screen.getByLabelText('邮箱'), ' First@example.test ');
  fireEvent.press(screen.getByRole('button', { name: '发送验证码' }));
}

test('can enter and verify a received code when the send response is lost', async () => {
  fetchMock.mockRejectedValueOnce(new Error('connection lost after the server accepted the request'));
  await openLogin();
  await screen.findByText('无法连接服务。请检查网络、服务地址和证书，再试一次。');
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  expect(screen.getByText(/如已收到验证码.*first@example\.test/)).toBeOnTheScreen();

  fetchMock.mockResolvedValueOnce(reply({ token: 'test-token', user: account }))
    .mockResolvedValueOnce(reply(account)).mockResolvedValueOnce(reply([]));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '001234');
  fireEvent.press(screen.getByRole('button', { name: '验证并登录' }));
  expect(await screen.findByRole('header', { name: '主页' })).toBeOnTheScreen();
  await screen.findByText('当前账号暂无可访问的工作区。');
  expect(screen.queryByText('Test Account')).toBeNull();
  expect(fetchMock).toHaveBeenNthCalledWith(2, origin + '/auth/verify-code',
    expect.objectContaining({ body: JSON.stringify({ email, code: '001234' }) }));
});

test('retains the OTP input after throttling and resets the challenge when changing email', async () => {
  fetchMock.mockResolvedValueOnce(reply({}, 429)).mockResolvedValueOnce(reply({}, 429));
  await openLogin();
  await screen.findByText('请求过于频繁，请稍后重试。');
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '001234');
  fireEvent.press(screen.getByRole('button', { name: '重新发送' }));
  await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url === origin + '/auth/send-code')).toHaveLength(2));
  await waitFor(() => expect(screen.getByRole('button', { name: '修改邮箱' })).toBeEnabled());
  expect(screen.getByLabelText('邮箱验证码')).toHaveDisplayValue('001234');

  fireEvent.press(screen.getByRole('button', { name: '修改邮箱' }));
  expect(screen.queryByText('请求过于频繁，请稍后重试。')).not.toBeOnTheScreen();
  fireEvent.changeText(screen.getByLabelText('邮箱'), 'second@example.test');
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  expect(screen.getByText(/如已收到验证码.*second@example\.test/)).toBeOnTheScreen();
  expect(screen.getByLabelText('邮箱验证码')).toHaveDisplayValue('');
  expect(screen.getByRole('button', { name: '验证并登录' })).toBeDisabled();
  fetchMock.mockResolvedValueOnce(reply({}, 400));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '007890');
  fireEvent.press(screen.getByRole('button', { name: '验证并登录' }));
  await screen.findByText('验证码无效或已过期。请检查验证码，或重新发送。');
  expect(fetchMock).toHaveBeenCalledWith(origin + '/auth/verify-code', expect.objectContaining({
    body: JSON.stringify({ email: 'second@example.test', code: '007890' }),
  }));
});

test('shows a native write error and keeps the account visible when logout fails', async () => {
  getItem.mockResolvedValue(JSON.stringify({ origin, token: 'old-token', userId: account.id }));
  fetchMock.mockResolvedValueOnce(reply(account));
  setItem.mockRejectedValueOnce(new Error('SecureStore commit failed'));
  render(<App />);
  await screen.findByRole('header', { name: '主页' });
  await selectNav('账号与设置');
  await screen.findByText('Test Account');
  expect(getItem).toHaveBeenCalledWith('multica.preview.session.v1');

  fireEvent.press(screen.getByRole('button', { name: '退出登录' }));
  expect(await screen.findByText('无法确认本机会话已更改。请重试刚才的操作。')).toBeOnTheScreen();
  expect(screen.getByText('Test Account')).toBeOnTheScreen();
  expect(screen.queryByLabelText('邮箱')).not.toBeOnTheScreen();
  expect(setItem).toHaveBeenCalledWith('multica.preview.session.v1', JSON.stringify({ origin }));
});

test('keeps account navigation usable with an empty workspace directory and leaves it on session expiry', async () => {
  let expired = false;
  getItem.mockImplementation(async (key) => key === 'multica.preview.session.v1'
    ? JSON.stringify({ origin, token: 'empty-token', userId: account.id }) : null);
  fetchMock.mockImplementation(async (url) => {
    if (url === origin + '/api/me') return reply(account);
    if (url === origin + '/api/workspaces') return expired ? reply({}, 401) : reply([]);
    throw new Error('Unexpected request ' + url);
  });
  render(<App />);
  await screen.findByRole('header', { name: '主页' });
  await screen.findByText('当前账号暂无可访问的工作区。');
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  expect(screen.getByRole('button', { name: '主页', selected: true })).toBeOnTheScreen();
  expect(screen.getByRole('button', { name: '智能体聊天' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '成员聊天' })).toBeDisabled();
  fireEvent.press(screen.getByRole('button', { name: '工作区管理' }));
  expect(screen.getByRole('button', { name: '添加工作区' })).toBeEnabled();
  fireEvent.press(screen.getByRole('button', { name: '切换工作区' }));
  expect(screen.getByRole('header', { name: '选择工作区' })).toBeOnTheScreen();
  await selectNav('账号与设置');
  expect(screen.getByText(account.name)).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '查看工作区' }));
  await screen.findByText('当前账号暂无可访问的工作区。');
  expired = true;
  fireEvent.press(screen.getByRole('button', { name: '刷新工作区' }));
  await screen.findByRole('header', { name: '邮箱登录' });
  expect(screen.getByText('会话已失效，请重新登录。')).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: '打开导航' })).not.toBeOnTheScreen();
  expect(screen.queryByText(account.name)).not.toBeOnTheScreen();
});

test('backs out from a workspace root while preserving the explicit picker and account return paths', async () => {
  const workspace = { id: 'back-workspace', slug: 'back', name: 'Back workspace' };
  const listener = jest.spyOn(BackHandler, 'addEventListener');
  function pressBack(expected: boolean) {
    act(() => {
      expect(listener.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(expected);
    });
  }
  function navigate(label: string) {
    fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
    fireEvent.press(screen.getByRole('button', { name: label }));
  }
  getItem.mockImplementation(async (key) => {
    if (key === 'multica.preview.session.v1') return JSON.stringify({ origin, token: 'back-token', userId: account.id });
    return key === dispatchKey(origin, account.id, '', '') ? workspace.id : null;
  });
  fetchMock.mockImplementation(async (url) => {
    if (url === origin + '/api/me') return reply(account);
    return reply(url === origin + '/api/workspaces' ? [workspace] : []);
  });
  render(<App />);
  await screen.findByText(workspace.name);
  expect(screen.getByRole('header', { name: '主页' })).toBeVisible();
  pressBack(false);
  navigate('工作区管理');
  fireEvent.press(screen.getByRole('button', { name: '切换工作区' }));
  expect(screen.getByRole('header', { name: '选择工作区' })).toBeVisible();
  pressBack(true);
  expect(screen.getByRole('header', { name: '工作区管理' })).toBeVisible();
  pressBack(true);
  expect(screen.getByRole('header', { name: '主页' })).toBeVisible();
  navigate('团队');
  navigate('账号与设置');
  expect(screen.getByRole('header', { name: '你的账号' })).toBeVisible();
  pressBack(true);
  expect(screen.getByRole('header', { name: '主页' })).toBeVisible();
  pressBack(false);
  expect(screen.queryByText(account.name)).toBeNull();
  expect(setItem).not.toHaveBeenCalled();
});

test('keeps the service field mounted through directory recovery and discards the editor on a service change', async () => {
  const workspace = { id: 'slow-workspace', slug: 'slow', name: 'Slow workspace' };
  const other = 'https://other.example.test';
  const otherAccount = { ...account, id: 'other-account', name: 'Other account' };
  let release = (_response: ReturnType<typeof reply>) => {};
  let directory = new Promise<ReturnType<typeof reply>>((resolve) => { release = resolve; });
  let releaseRefresh = (_response: ReturnType<typeof reply>) => {};
  const sessionRefresh = new Promise<ReturnType<typeof reply>>((resolve) => { releaseRefresh = resolve; });
  const foreground = new Set<() => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, handler) => {
    const activate = () => handler('active');
    if (type === 'change') foreground.add(activate);
    return { remove: () => { foreground.delete(activate); } };
  });
  jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => ({ close: jest.fn() }) as unknown as WebSocket);
  getItem.mockImplementation(async (key) => {
    if (key === 'multica.preview.session.v1') return JSON.stringify({ origin, token: 'slow-token', userId: account.id });
    return key === dispatchKey(origin, account.id, '', '') ? workspace.id : null;
  });
  fetchMock.mockImplementation(async (url) => {
    if (url === origin + '/api/me') return reply(account);
    if (url === origin + '/api/workspaces') return directory;
    if (url === origin + '/api/auth/refresh') return sessionRefresh;
    if (url === other + '/auth/verify-code') return reply({ token: 'other-token', user: otherAccount });
    if (url === other + '/api/me') return reply(otherAccount);
    return reply([]);
  });
  render(<App />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(origin + '/api/workspaces', expect.anything()));
  await selectNav('账号与设置');
  fireEvent.press(screen.getByRole('button', { name: '更改' }));
  const field = screen.getByLabelText('Multica 服务地址');
  fireEvent(field, 'focus');
  fireEvent.changeText(field, other);
  await act(async () => { release(reply([workspace])); });
  await screen.findByText(workspace.name);

  async function refreshDirectory(rows: object[]) {
    directory = Promise.resolve(reply(rows));
    await act(async () => {
      for (const activate of [...foreground]) activate();
    });
    const current = screen.getByLabelText('Multica 服务地址');
    expect(current).toBe(field);
    expect(current).toHaveDisplayValue(other);
    expect(current).toHaveStyle({ borderWidth: 2 });
    expect(current).toHaveProp('editable', true);
  }
  await refreshDirectory([]);
  expect(screen.queryByText(workspace.name)).not.toBeOnTheScreen();
  await refreshDirectory([workspace]);
  expect(screen.getByText(workspace.name)).toBeOnTheScreen();

  expect(screen.getByRole('button', { name: '保存服务地址' })).toBeDisabled();
  await act(async () => { releaseRefresh(reply({ renewed: false, check_again_in_seconds: 60 })); });
  fireEvent.press(screen.getByRole('button', { name: '保存服务地址' }));
  await screen.findByRole('header', { name: '邮箱登录' });
  expect(screen.getByText(other)).toBeOnTheScreen();
  expect(screen.queryByText(workspace.name)).not.toBeOnTheScreen();
  expect(setItem).toHaveBeenCalledWith('multica.preview.session.v1', JSON.stringify({ origin: other }));
  fireEvent.changeText(screen.getByLabelText('邮箱'), otherAccount.email);
  fireEvent.press(screen.getByRole('button', { name: '输入已收到的验证码' }));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '001234');
  fireEvent.press(screen.getByRole('button', { name: '验证并登录' }));
  await screen.findByRole('header', { name: '主页' });
  await selectNav('账号与设置');
  await screen.findByText(otherAccount.name);
  fireEvent.press(screen.getByRole('button', { name: '更改' }));
  expect(screen.getByLabelText('Multica 服务地址')).toHaveDisplayValue(other);
  expect(screen.queryByText(workspace.name)).not.toBeOnTheScreen();
});

test('retries saving the current workspace when the picker is reopened after a storage failure', async () => {
  const workspace = { id: 'retry-workspace', slug: 'retry', name: 'Retry workspace' };
  getItem.mockImplementation(async (key) => key === 'multica.preview.session.v1'
    ? JSON.stringify({ origin, token: 'retry-token', userId: account.id }) : null);
  setItem.mockRejectedValueOnce(new Error('SecureStore commit failed'));
  fetchMock.mockImplementation(async (url) => {
    if (url === origin + '/api/me') return reply(account);
    if (url === origin + '/api/workspaces') return reply([workspace]);
    return reply([]);
  });
  render(<App />);
  await screen.findByText(workspace.name);
  await screen.findByText('无法读取或保存上次选择的工作区。');
  await selectNav('工作区管理');
  fireEvent.press(screen.getByRole('button', { name: '切换工作区' }));
  fireEvent.press(screen.getByRole('button', { name: workspace.name }));
  await waitFor(() => expect(setItem).toHaveBeenCalledTimes(2));
  expect(setItem.mock.calls[1]).toEqual(setItem.mock.calls[0]);
  expect(screen.queryByText('无法读取或保存上次选择的工作区。')).not.toBeOnTheScreen();
});

test('opens scoped Runtime and agent data and clears it when access is revoked', async () => {
  getItem.mockImplementation(async key => key === 'multica.preview.session.v1'
    ? JSON.stringify({ origin, token: 'device-token', userId: account.id }) : null);
  const workspace = { id: 'ws-1', slug: 'test-workspace', name: 'Test Workspace' };
  const runtime = {
    id: 'rt-1', workspace_id: workspace.id, name: 'Desktop', status: 'online', owner_id: account.id,
  };
  const agent = { id: 'a-1', workspace_id: workspace.id, name: 'Runner', runtime_id: runtime.id, runtime_bound: true };
  fetchMock.mockImplementation(async url => {
    if (url === origin + '/api/me') return reply(account);
    if (url === origin + '/api/workspaces') return reply([workspace]);
    if (url === origin + '/api/runtimes') return reply([runtime]);
    if (url === origin + '/api/agents') return reply([agent]);
    if (url === origin + '/api/inbox/unread-count') return reply({ count: 0 });
    return reply([]);
  });
  render(<App />);
  await screen.findByText(workspace.name);
  await selectNav('团队');
  expect(await screen.findByText('Runner')).toBeOnTheScreen();
  expect(screen.getByText('在线 · 绑定 1 个智能体')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: 'Desktop，在线 · 绑定 1 个智能体' }));
  expect(screen.getByText('Runtime ID rt-1')).toBeOnTheScreen();
  expect(fetchMock).toHaveBeenCalledWith(origin + '/api/runtimes', expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer device-token', 'X-Workspace-Slug': workspace.slug }),
  }));
  fetchMock.mockResolvedValueOnce(reply([]));
  fireEvent.press(screen.getByRole('button', { name: '刷新' }));
  expect(await screen.findByText('当前账号无权访问，或资源已移除。')).toBeOnTheScreen();
  expect(screen.queryByText('Desktop')).not.toBeOnTheScreen();
  expect(screen.queryByText('Runner')).not.toBeOnTheScreen();
});

test('confirms a scoped dispatch once and shows the server-recorded Runtime when it differs', async () => {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  const socket = { send: jest.fn(), close: jest.fn() } as unknown as WebSocket;
  const websocket = jest.spyOn(globalThis, 'WebSocket').mockImplementation(() => socket);
  const stored = new Map([
    ['multica.preview.session.v1', JSON.stringify({ origin, token: 'test-token', userId: account.id })],
  ]);
  getItem.mockImplementation(async (key) => stored.get(key) ?? null);
  setItem.mockImplementation(async (key, value) => { stored.set(key, value); });
  const workspace = { id: 'ws-1', slug: 'test-space', name: 'Test Space' };
  const issue = {
    id: 'issue-1', identifier: 'TEST-5', title: 'Preview task', status: 'todo', workspace_id: workspace.id,
    revision: 5, assignee_id: null, assignee_type: null,
  };
  const runtimes = [
    { id: 'r-a', workspace_id: workspace.id, name: 'Desktop A', status: 'online', owner_id: account.id },
    { id: 'r-b', workspace_id: workspace.id, name: 'Desktop B', status: 'online', owner_id: account.id },
  ];
  const assignedIssue = { ...issue, revision: 6, assignee_id: 'agent-1', assignee_type: 'agent' };
  const run = {
    id: 'task-1', workspace_id: workspace.id, issue_id: issue.id, agent_id: 'agent-1',
    runtime_id: 'r-b', status: 'failed', started_at: '2026-11-25T18:00:00Z',
    error: 'Controlled failure', failure_reason: 'test_failure',
    attribution: {
      source: 'direct_human', precise: true, originator: { id: account.id },
      evidence: { kind: 'issue_assignment', ref_id: issue.id },
    },
  };
  let writes = 0;
  fetchMock.mockImplementation(async (input, options) => {
    const path = String(input).slice(origin.length);
    const agent = {
      id: 'agent-1', workspace_id: workspace.id, name: 'Test Runner', owner_id: account.id,
      runtime_id: writes ? 'r-b' : 'r-a', runtime_bound: true,
    };
    switch (path) {
      case '/api/me': return reply(account);
      case '/api/workspaces': return reply([workspace]);
      case '/api/runtimes': return reply(runtimes);
      case '/api/agents': return reply([agent]);
      case '/api/agents/agent-1': return reply(agent);
      case '/api/issues?limit=30&offset=0': return reply({ issues: [issue], total: 1 });
      case '/api/issues/issue-1/active-task': return reply({ tasks: [] });
      case '/api/issues/issue-1/task-runs': return reply(writes ? [run] : []);
      case '/api/issues/preview-trigger':
        return reply({ total_count: 1, triggers: [{ issue_id: issue.id, agent_id: agent.id }] });
      case '/api/issues/issue-1':
        if (options?.method !== 'PUT') return reply(writes ? assignedIssue : issue);
        writes += 1;
        return reply({
          ...assignedIssue, run_outcome: { target_type: 'agent', target_id: agent.id, status: 'queued' },
        });
      case '/api/tasks/task-1/messages':
        return reply([{ task_id: run.id, issue_id: issue.id, seq: 1, type: 'text', content: 'Evidence output' }]);
      default: throw new Error('Unexpected mock request ' + path);
    }
  });
  render(<App />);
  await screen.findByText(workspace.name);
  await waitFor(() => expect(websocket).toHaveBeenCalledWith(
    `wss://first.example.test/ws?workspace_slug=test-space&client_platform=mobile&client_os=android&client_version=${config.expo.version}`,
  ));
  act(() => {
    socket.onopen?.(new Event('open'));
    socket.onmessage?.({ data: '{"type":"auth_ack"}' } as MessageEvent);
  });
  expect(socket.send).toHaveBeenCalledWith('{"type":"auth","payload":{"token":"test-token"}}');
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  fireEvent.press(screen.getByTestId('workspace-scrim', { includeHiddenElements: true }));
  expect(screen.queryByRole('button', { name: '账号与设置' })).not.toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  fireEvent.press(await screen.findByRole('button', { name: '关闭导航' }));
  expect(screen.queryByRole('button', { name: '账号与设置' })).not.toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  fireEvent(screen.getByTestId('workspace-drawer'), 'requestClose');
  expect(screen.queryByRole('button', { name: '账号与设置' })).not.toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  fireEvent.press(await screen.findByRole('button', { name: '议题' }));
  fireEvent.press(await screen.findByRole('button', { name: /TEST-5 · Preview task/ }));
  fireEvent.press(await screen.findByRole('button', { name: 'Desktop A · 在线' }));
  fireEvent.press(await screen.findByRole('button', { name: 'Test Runner' }));
  expect(screen.getByText('Test Runner → Desktop A')).toBeOnTheScreen();
  expect(writes).toBe(0);
  const submit = screen.getByRole('button', { name: '确认并派发' });
  act(() => {
    fireEvent.press(submit);
    fireEvent.press(submit);
  });
  const details = await screen.findByRole('button', { name: '查看可能关联的运行' });
  await waitFor(() => expect(screen.getByText(/当前绑定或可用权限已变更/)).toBeOnTheScreen());
  expect(writes).toBe(1);
  fireEvent.press(details);
  expect(await screen.findByText('Controlled failure')).toBeOnTheScreen();
  expect(screen.getByText(/服务端记录的执行 Runtime.*Desktop B/s)).toBeOnTheScreen();
  expect(screen.getByText('运行记录中的 Runtime 与提交时选择的设备不同。')).toBeOnTheScreen();
  expect(await screen.findByText('Evidence output')).toBeOnTheScreen();
  fireEvent.press(screen.getByRole('button', { name: '返回议题' }));
  expect(await screen.findByRole('header', { name: '运行历史' })).toBeOnTheScreen();
});

test('keeps the selected issue and run, search and page across viewport changes', async () => {
  const window = Dimensions.get('window');
  const resize = (width: number, fontScale = 1) => act(() => {
    Dimensions.set({ window: { ...window, width, fontScale } });
  });
  const workspace = { id: 'ws-layout', slug: 'layout', name: 'Layout Workspace' };
  const issue = {
    id: 'layout-issue', workspace_id: workspace.id, identifier: 'LAYOUT-33', title: 'Review layout',
    status: 'done', assignee_id: 'test-member', assignee_type: 'member',
  };
  const run = { id: 'layout-run', workspace_id: workspace.id, issue_id: issue.id, status: 'completed' };
  const request = jest.fn(async (path: string) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issues?limit=30&offset=0') return { issues: [], total: 0 };
    if (path === '/api/issues?limit=30&offset=0&q=layout') return { issues: [], total: 31 };
    if (path === '/api/issues?limit=30&offset=30&q=layout') return { issues: [issue], total: 31 };
    if (path === '/api/issues/layout-issue') return issue;
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [run];
    if (path.endsWith('/messages')) return [];
    throw new Error('Unexpected layout mock request ' + path);
  });
  const back = jest.spyOn(BackHandler, 'addEventListener');
  resize(390);
  const app = render(<WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: () => {} }}
    userId={account.id} origin={origin} storageFor={() => ({ read: async () => null, write: async () => {} })}
    onClose={() => {}} />);
  try {
    await screen.findByText(workspace.name);
    fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
    fireEvent.press(screen.getByLabelText('议题'));
    fireEvent.changeText(screen.getByLabelText('搜索议题'), 'layout');
    fireEvent.press(screen.getByRole('button', { name: '搜索' }));
    fireEvent.press(await screen.findByRole('button', { name: '下一页' }));
    const issueRow = await screen.findByRole('button', { name: /LAYOUT-33/ });
    fireEvent.press(issueRow);
    expect(await screen.findByRole('header', { name: issue.title })).toBeOnTheScreen();
    expect(screen.queryByLabelText('搜索议题')).not.toBeOnTheScreen();
    fireEvent.press(await screen.findByRole('button', { name: /成功 · layout-run/ }));
    expect(await screen.findByRole('header', { name: '运行状态 · 成功' })).toBeOnTheScreen();

    resize(1120);
    expect(screen.getByTestId('workspace-sidebar')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /LAYOUT-33/, selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('header', { name: '运行状态 · 成功' })).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: '收起侧栏' }));
    expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
    expect(screen.getByRole('button', { name: '展开侧栏' })).toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: '展开侧栏' }));

    resize(850, 2);
    expect(screen.queryByLabelText('搜索议题')).not.toBeOnTheScreen();
    resize(390);
    expect(screen.getByRole('header', { name: '运行状态 · 成功' })).toBeOnTheScreen();
    const event = {} as Parameters<Parameters<typeof BackHandler.addEventListener>[1]>[0];
    act(() => { expect(back.mock.calls.at(-1)?.[1](event)).toBe(true); });
    expect(screen.getByRole('header', { name: issue.title })).toBeOnTheScreen();
    act(() => { expect(back.mock.calls.at(-1)?.[1](event)).toBe(true); });
    expect(screen.getByLabelText('搜索议题')).toHaveProp('value', 'layout');
    expect(screen.getByRole('button', { name: '上一页' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /LAYOUT-33/ })).toBeOnTheScreen();
  } finally {
    app.unmount();
    resize(window.width, window.fontScale);
  }
});

test('returns only sidebar focus to the menu across width, font and repeated collapse changes', async () => {
  const window = Dimensions.get('window');
  const resize = (width: number, fontScale = 1) => act(() => {
    Dimensions.set({ window: { ...window, width, fontScale } });
  });
  const workspace = { id: 'ws-focus', slug: 'focus', name: 'Focus Workspace' };
  const second = { id: 'ws-focus-other', slug: 'focus-other', name: 'Other Workspace' };
  const request = jest.fn(async (path: string) => {
    if (path === '/api/workspaces') return [workspace, second];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    throw new Error('Unexpected focus mock request ' + path);
  });
  const inside = {};
  const outside = {};
  const ownerDocument = { activeElement: outside };
  const menu = { focus: jest.fn(() => { ownerDocument.activeElement = menu; }) };
  const sidebar = { ownerDocument, contains: (element: object) => element === inside };
  const handOff = sidebarFocus.handOffSidebarFocus;
  jest.spyOn(sidebarFocus, 'handOffSidebarFocus').mockImplementation(() =>
    handOff(sidebar as unknown as View, menu as unknown as View),
  );
  resize(1040);
  const app = render(<WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: () => {} }}
    userId={account.id} origin={origin} storageFor={() => ({ read: async () => null, write: async () => {} })}
    onClose={() => {}} />);
  try {
    await screen.findByText(workspace.name);
    expect(screen.getByTestId('workspace-sidebar')).toBeOnTheScreen();

    ownerDocument.activeElement = inside;
    resize(390);
    expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
    expect(ownerDocument.activeElement).toBe(menu);
    expect(menu.focus).toHaveBeenCalledTimes(1);

    resize(1040);
    ownerDocument.activeElement = outside;
    resize(390);
    expect(ownerDocument.activeElement).toBe(outside);
    expect(menu.focus).toHaveBeenCalledTimes(1);

    resize(1040);
    ownerDocument.activeElement = inside;
    resize(1040, 2);
    expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
    expect(ownerDocument.activeElement).toBe(menu);
    expect(menu.focus).toHaveBeenCalledTimes(2);

    resize(1040);
    for (let i = 0; i < 2; i++) {
      ownerDocument.activeElement = inside;
      fireEvent.press(screen.getByRole('button', { name: '收起侧栏' }));
      expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
      expect(ownerDocument.activeElement).toBe(menu);
      fireEvent.press(screen.getByRole('button', { name: '展开侧栏' }));
      expect(screen.getByTestId('workspace-sidebar')).toBeOnTheScreen();
    }
    expect(menu.focus).toHaveBeenCalledTimes(4);

    await selectNav('工作区管理');
    fireEvent.press(screen.getByRole('button', { name: '切换工作区' }));
    fireEvent.press(await screen.findByRole('button', { name: second.name }));
    expect(screen.getByText(second.name)).toBeOnTheScreen();
    ownerDocument.activeElement = outside;
    resize(390);
    expect(ownerDocument.activeElement).toBe(outside);
    expect(menu.focus).toHaveBeenCalledTimes(4);
  } finally {
    app.unmount();
    resize(window.width, window.fontScale);
  }
});

test('updates measured text and retains the Android run when native font size changes', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const window = Dimensions.get('window');
  act(() => Dimensions.set({ window: { ...window, width: 1040, fontScale: 1 } }));
  let systemFontScale = 1;
  const listeners = new Set<() => void>();
  const native = {
    getFontScale: jest.fn(() => systemFontScale),
    // Distinct results for the title and status exercise Android's conversion contract.
    fontSizeInDp: jest.fn((sp: number) => systemFontScale === 1 ? sp : sp + (sp < 20 ? 13 : 15)),
    addListener: jest.fn((event: string, listener: () => void) => {
      expect(event).toBe('onFontScaleChanged');
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    }),
  };
  jest.mocked(requireNativeModule).mockReturnValue(native);
  const android = jest.requireActual<typeof import('../src/useWorkspaceFontScale.android')>('../src/useWorkspaceFontScale.android');
  jest.spyOn(workspaceFontScale, 'useWorkspaceFontScale').mockImplementation(android.useWorkspaceFontScale);
  jest.spyOn(workspaceFontScale, 'createWorkspaceFontSizeResolver').mockImplementation(android.createWorkspaceFontSizeResolver);
  const handoff = jest.spyOn(sidebarFocus, 'handOffSidebarFocus');

  const workspace = { id: 'ws-font', slug: 'font', name: 'Font test workspace' };
  const issue = {
    id: 'font-issue', workspace_id: workspace.id, identifier: 'FONT-1', title: 'Inspect font layout',
    status: 'done', assignee_id: 'test-member', assignee_type: 'member',
  };
  const run = { id: 'font-run', workspace_id: workspace.id, issue_id: issue.id, status: 'completed' };
  let authenticated = account;
  getItem.mockImplementation(async (key) => key === 'multica.preview.session.v1'
    ? JSON.stringify({ origin, token: 'font-token', userId: authenticated.id }) : null);
  fetchMock.mockImplementation(async (input) => {
    const path = String(input).slice(origin.length);
    if (path === '/api/me') return reply(authenticated);
    if (path === '/api/auth/refresh') return reply({ renewed: false, check_again_in_seconds: 60 });
    if (path === '/api/workspaces') return reply([workspace]);
    if (path === '/api/runtimes' || path === '/api/agents') return reply([]);
    if (path.startsWith('/api/issues?')) return reply({ issues: [issue], total: 1 });
    if (path === '/api/issues/font-issue') return reply(issue);
    if (path.endsWith('/active-task')) return reply({ tasks: [] });
    if (path.endsWith('/task-runs')) return reply([run]);
    if (path.endsWith('/messages')) return reply([]);
    throw new Error('Unexpected font-scale request ' + path);
  });

  const emitNativeChange = () => act(() => { for (const listener of listeners) listener(); });
  let app = render(<App />);
  try {
    await screen.findByText(workspace.name);
    fireEvent.press(screen.getByLabelText('议题'));
    fireEvent.changeText(screen.getByLabelText('搜索议题'), 'font');
    fireEvent.press(screen.getByRole('button', { name: '搜索' }));
    fireEvent.press(await screen.findByRole('button', { name: /FONT-1/ }));
    fireEvent.press(await screen.findByRole('button', { name: /成功 · font-run/ }));
    const status = await screen.findByRole('header', { name: '运行状态 · 成功' });
    const pane = screen.getByTestId('issue-detail-pane');
    expect(status).toHaveStyle({ fontSize: 19 });
    expect(listeners.size).toBe(1);

    // Simulate the native configuration callback with the Activity still active.
    let finishHandOff = () => {};
    handoff.mockReturnValueOnce(new Promise<void>((resolve) => { finishHandOff = resolve; }));
    systemFontScale = 2;
    emitNativeChange();
    expect(Dimensions.get('window').fontScale).toBe(1);
    expect(screen.getByTestId('workspace-sidebar')).toBeVisible();
    expect(screen.getByLabelText('搜索议题')).toBeVisible();
    await act(async () => { finishHandOff(); });
    expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /FONT-1/, selected: true })).toBeOnTheScreen();
    expect(status).toHaveStyle({ fontSize: 32 });
    expect(status).toHaveProp('allowFontScaling', false);
    expect(screen.getByRole('header', { name: issue.title })).toHaveStyle({ fontSize: 38 });
    expect(screen.getByTestId('issue-detail-pane')).toBe(pane);
    const conversions = native.fontSizeInDp.mock.calls.length;
    emitNativeChange();
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(native.fontSizeInDp).toHaveBeenCalledTimes(conversions);

    // The native foreground callback uses the same notification path.
    systemFontScale = 1;
    emitNativeChange();
    expect(screen.getByTestId('workspace-sidebar')).toBeOnTheScreen();
    expect(status).toHaveStyle({ fontSize: 19 });

    fireEvent.press(screen.getByRole('button', { name: '账号与设置' }));
    expect(screen.getByRole('header', { name: '你的账号' })).toBeVisible();
    expect(screen.getByRole('button', { name: '账号与设置', selected: true })).toBeVisible();
    expect(screen.queryByRole('header', { name: '运行状态 · 成功' })).not.toBeOnTheScreen();
    fireEvent.press(screen.getByRole('button', { name: '收起侧栏' }));
    fireEvent.press(screen.getByRole('button', { name: '展开侧栏' }));
    fireEvent.press(screen.getByLabelText('议题'));
    expect(screen.getByRole('header', { name: '运行状态 · 成功' })).toBeVisible();
    expect(screen.getByTestId('issue-detail-pane')).toBe(pane);
    expect(screen.getByLabelText('搜索议题')).toHaveProp('value', 'font');

    app.unmount();
    expect(listeners.size).toBe(0);
    systemFontScale = 2;
    app = render(<App />);
    expect(await screen.findByRole('header', { name: '运行状态 · 成功' })).toHaveStyle({ fontSize: 32 });
    expect(screen.queryByTestId('workspace-sidebar')).not.toBeOnTheScreen();
    expect(listeners.size).toBe(1);
    fireEvent.press(screen.getByRole('button', { name: '返回议题' }));
    expect(screen.getByRole('header', { name: issue.title })).toBeOnTheScreen();
    expect(screen.getByLabelText('搜索议题')).toHaveProp('value', 'font');

    fireEvent.press(screen.getByRole('button', { name: '展开侧栏' }));
    fireEvent.press(screen.getByRole('button', { name: '账号与设置' }));
    fireEvent.press(await screen.findByRole('button', { name: '退出登录' }));
    expect(await screen.findByLabelText('邮箱')).toBeOnTheScreen();
    expect(listeners.size).toBe(0);
    app.unmount();
    authenticated = { ...account, id: 'another-account', name: 'Another account' };
    app = render(<App />);
    expect(await screen.findByRole('header', { name: '主页' })).toBeVisible();
    expect(screen.queryByText('Another account')).toBeNull();
    expect(screen.queryByText(issue.title)).not.toBeOnTheScreen();
  } finally {
    app.unmount();
    act(() => Dimensions.set({ window }));
  }
});

test('groups issues by ordered workflow keys and filters the whole search on the server', async () => {
  const workspace = { id: 'ws-workflow', slug: 'workflow', name: 'Workflow test' };
  const wire = { workspace_id: workspace.id, assignee_id: null, assignee_type: null };
  const issues = [
    { ...wire, id: 'todo-row', identifier: 'FLOW-1', title: 'Todo issue', status: 'todo' },
    { ...wire, id: 'design-row', identifier: 'FLOW-2', title: 'Design issue', status: 'design_review', status_name: '复核' },
    { ...wire, id: 'qa-row', identifier: 'FLOW-3', title: 'QA issue', status: 'qa_review', status_name: '复核' },
  ];
  const request = jest.fn(async (path: string) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [
      { ...wire, key: 'qa_review', name: '复核' },
      { ...wire, key: 'design_review', name: '复核' },
      { ...wire, key: 'todo', name: 'Todo' },
    ] };
    if (path.startsWith('/api/issues?')) {
      const status = new URLSearchParams(path.split('?')[1]).get('statuses');
      const matching = status ? issues.filter((issue) => issue.status === status) : issues;
      return { issues: matching, total: status ? 31 : matching.length };
    }
    throw new Error('Unexpected workflow request ' + path);
  });
  render(<WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: () => {} }}
    userId={account.id} origin={origin} storageFor={() => ({ read: async () => null, write: async () => {} })}
    onClose={() => {}} />);
  await screen.findByText(workspace.name);
  fireEvent.press(screen.getByRole('button', { name: '打开导航' }));
  fireEvent.press(screen.getByLabelText('议题'));
  await screen.findByRole('button', { name: /FLOW-3/ });
  expect(screen.getAllByRole('header', { name: '复核' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: /FLOW-/ }).map((item) => item.props.accessibilityLabel))
    .toEqual(['FLOW-3 · QA issue · 复核', 'FLOW-2 · Design issue · 复核', 'FLOW-1 · Todo issue · 待办']);
  expect(request).toHaveBeenCalledWith('/api/issue-statuses', 'GET', workspace.slug);

  fireEvent.changeText(screen.getByLabelText('搜索议题'), 'issue');
  fireEvent.press(screen.getByRole('button', { name: '搜索' }));
  await screen.findByRole('button', { name: /FLOW-3/ });
  fireEvent.press(screen.getByRole('button', { name: '状态 · 全部状态' }));
  fireEvent.press(screen.getAllByRole('button', { name: '复核' })[0]);
  await screen.findByRole('button', { name: /FLOW-3/ });
  expect(screen.queryByRole('button', { name: /FLOW-2/ })).not.toBeOnTheScreen();
  expect(screen.getByLabelText('搜索议题')).toHaveProp('value', 'issue');
  fireEvent.press(screen.getByRole('button', { name: '下一页' }));
  await waitFor(() => expect(request).toHaveBeenCalledWith(
    '/api/issues?limit=30&offset=30&q=issue&statuses=qa_review', 'GET', workspace.slug,
  ));
});

function mockIssueScreen(stored: string | null, options: {
  refuseFirst?: boolean; originalUnavailable?: boolean; revision?: number;
} = {}) {
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  const workspace = { id: 'ws-recovery', slug: 'recovery', name: 'Recovery' };
  const runtime = { id: 'runtime', name: 'Desktop', device: '', status: 'online', lastSeen: '', selectable: true };
  const agents = [
    ...(options.originalUnavailable ? [] : [
      { id: 'archived-agent', name: 'Original Runner', runtimeId: runtime.id, callable: true },
    ]),
    { id: 'replacement', name: 'Replacement Runner', runtimeId: runtime.id, callable: true },
  ];
  const issue = {
    id: 'issue-recovery', workspace_id: workspace.id, identifier: 'TEST-6', title: 'Reviewed edit',
    status: 'todo', revision: options.revision ?? 9, assignee_id: null as string | null, assignee_type: null as string | null,
  };
  const writes: object[] = [];
  render(<IssueScreen workspace={workspace} userId={account.id} issueId={issue.id} runId=""
    invalidation={0} storageKey={issue.id} onRun={() => {}} onInvalidate={() => {}} setDispatching={() => {}}
    devices={{ runtimes: [runtime], agents }} devicesFresh
    dispatchStorage={{
      read: async () => stored,
      write: async (value) => { stored = value; },
    }}
    connection={{
      downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: () => {},
      request: async (path, method, _slug, body) => {
        const assignment = body as { assignee_id: string };
        if (method === 'PUT') {
          writes.push(body!);
          if (options.refuseFirst && writes.length === 1) throw new AuthError('request', {
            status: 400, body: { error: 'cannot assign to archived agent' },
          });
          issue.assignee_id = assignment.assignee_id;
          issue.assignee_type = 'agent';
          issue.revision += 1;
          return { ...issue, run_outcome: { target_type: 'agent', target_id: issue.assignee_id, status: 'queued' } };
        }
        if (path === '/api/issues/' + issue.id) return { ...issue };
        if (path.endsWith('/active-task')) return { tasks: [] };
        if (path.endsWith('/task-runs')) return [];
        if (path === '/api/issues/preview-trigger') {
          return { total_count: 1, triggers: [{ issue_id: issue.id, agent_id: assignment.assignee_id }] };
        }
        if (path === '/api/workspaces') return [workspace];
        if (path === '/api/runtimes') return [{ ...runtime, workspace_id: workspace.id, owner_id: account.id }];
        const agentWire = agents.map((agent) => ({
          id: agent.id, name: agent.name, workspace_id: workspace.id, owner_id: account.id,
          runtime_bound: true, runtime_id: runtime.id,
        }));
        if (path === '/api/agents') return agentWire;
        if (path.startsWith('/api/agents/')) return agentWire.find((agent) => path.endsWith('/' + agent.id));
        throw new Error('Unexpected request ' + path);
      },
    }} />);
  return { issue, writes, stored: () => JSON.parse(stored ?? 'null') };
}

async function chooseAgent(name: string) {
  fireEvent.press(await screen.findByRole('button', { name: 'Desktop · 在线' }));
  fireEvent.press(await screen.findByRole('button', { name }));
  const confirm = await screen.findByRole('button', { name: '确认并派发' });
  await waitFor(() => expect(confirm).toBeEnabled());
  return confirm;
}

test('offers an explicit local close for a revised issue, then requires a new confirmation', async () => {
  const mock = mockIssueScreen(JSON.stringify({
    agentId: 'archived-agent', runtimeId: 'runtime', revision: 8, before: [], outcome: 'unconfirmed', reason: '',
  }));
  expect(await screen.findByText('派发结果待核对')).toBeOnTheScreen();
  expect(screen.queryByRole('header', { name: '派发到设备' })).not.toBeOnTheScreen();
  fireEvent.press(await screen.findByRole('button', { name: '已核对，结束旧尝试' }));
  expect(await screen.findByText('已结束旧尝试')).toBeOnTheScreen();
  expect(mock.stored().outcome).toBe('closed');
  expect(mock.writes).toHaveLength(0);
  fireEvent.press(await chooseAgent('Replacement Runner'));
  expect(await screen.findByText('服务端报告已排队')).toBeOnTheScreen();
  expect(mock.writes).toEqual([{ assignee_type: 'agent', assignee_id: 'replacement', expected_revision: 9 }]);
});

test('shows a verified archived-agent refusal and allows the user to pick a replacement', async () => {
  const mock = mockIssueScreen(null, { refuseFirst: true });
  fireEvent.press(await chooseAgent('Original Runner'));
  expect(await screen.findByText('该智能体已归档，请选择其他智能体。')).toBeOnTheScreen();
  expect(await screen.findByText('服务端拒绝了本次提交')).toBeOnTheScreen();
  expect(screen.queryByText('派发结果待核对')).not.toBeOnTheScreen();
  expect(mock.stored().outcome).toBe('rejected');
  fireEvent.press(await chooseAgent('Replacement Runner'));
  expect(await screen.findByText('服务端报告已排队')).toBeOnTheScreen();
  expect(mock.writes).toHaveLength(2);
});

test('guides recovery when the original agent is absent at the same revision', async () => {
  const mock = mockIssueScreen(JSON.stringify({
    agentId: 'archived-agent', runtimeId: 'runtime', revision: 8, before: [], outcome: 'unconfirmed', reason: '',
  }), { revision: 8, originalUnavailable: true });
  expect(await screen.findByText(/原目标可能已不可用/)).toBeOnTheScreen();
  expect(screen.getByText(/只改标题并保存/)).toBeOnTheScreen();
  expect(screen.getByText(/用新议题验证独立的测试任务/)).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: '确认并派发' })).not.toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: '已核对，结束旧尝试' })).not.toBeOnTheScreen();
  mock.issue.revision = 9;
  fireEvent.press(await screen.findByRole('button', { name: '刷新' }));
  fireEvent.press(await screen.findByRole('button', { name: '已核对，结束旧尝试' }));
  await screen.findByText('已结束旧尝试');
  expect(mock.writes).toHaveLength(0);
  fireEvent.press(await chooseAgent('Replacement Runner'));
  expect(await screen.findByText('服务端报告已排队')).toBeOnTheScreen();
  expect(mock.writes).toEqual([{ assignee_type: 'agent', assignee_id: 'replacement', expected_revision: 9 }]);
  expect(mock.stored().previous).toEqual([{ agentId: 'archived-agent', runtimeId: 'runtime', revision: 8 }]);
});
