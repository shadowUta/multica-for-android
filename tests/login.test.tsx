import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import React from 'react';
import { BackHandler, Dimensions, useColorScheme } from 'react-native';
import App from '../src/App';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(), setItemAsync: jest.fn() }));
jest.mock('react-native-safe-area-context', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { SafeAreaProvider: View, SafeAreaView: View };
});

const origin = 'https://first.example.test';
const email = 'first@example.test';
const account = { id: 'account-1', email, name: 'Test Account' };
const fetchMock = jest.mocked(expoFetch);
const getItem = jest.mocked(getItemAsync);
const setItem = jest.mocked(setItemAsync);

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
  getItem.mockResolvedValue(JSON.stringify({ origin }));
  setItem.mockResolvedValue(undefined);
});

afterEach(() => { jest.restoreAllMocks(); });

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
    .mockResolvedValueOnce(reply(account));
  fireEvent.changeText(screen.getByLabelText('邮箱验证码'), '001234');
  fireEvent.press(screen.getByRole('button', { name: '验证并登录' }));
  expect(await screen.findByText('Test Account')).toBeOnTheScreen();
  expect(fetchMock).toHaveBeenCalledTimes(3);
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
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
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
  expect(fetchMock).toHaveBeenNthCalledWith(3, origin + '/auth/verify-code', expect.objectContaining({
    body: JSON.stringify({ email: 'second@example.test', code: '007890' }),
  }));
});

test('shows a native write error and keeps the account visible when logout fails', async () => {
  getItem.mockResolvedValue(JSON.stringify({ origin, token: 'old-token', userId: account.id }));
  fetchMock.mockResolvedValueOnce(reply(account));
  setItem.mockRejectedValueOnce(new Error('SecureStore commit failed'));
  render(<App />);
  await screen.findByText('Test Account');
  expect(getItem).toHaveBeenCalledWith('multica.preview.session.v1');

  fireEvent.press(screen.getByRole('button', { name: '退出登录' }));
  expect(await screen.findByText('无法确认本机会话已更改。请重试刚才的操作。')).toBeOnTheScreen();
  expect(screen.getByText('Test Account')).toBeOnTheScreen();
  expect(screen.queryByLabelText('邮箱')).not.toBeOnTheScreen();
  expect(setItem).toHaveBeenCalledWith('multica.preview.session.v1', JSON.stringify({ origin }));
});

test('opens scoped Runtime and agent data and clears it when access is revoked', async () => {
  getItem.mockResolvedValue(JSON.stringify({ origin, token: 'device-token', userId: account.id }));
  const workspace = { id: 'ws-1', slug: 'test-workspace', name: 'Test Workspace' };
  const runtime = {
    id: 'rt-1', workspace_id: workspace.id, name: 'Desktop', status: 'online', owner_id: account.id,
  };
  const agent = { id: 'a-1', workspace_id: workspace.id, name: 'Runner', runtime_id: runtime.id, runtime_bound: true };
  fetchMock.mockResolvedValueOnce(reply(account)).mockResolvedValueOnce(reply([workspace]))
    .mockResolvedValueOnce(reply([workspace])).mockResolvedValueOnce(reply([runtime])).mockResolvedValueOnce(reply([agent]));
  render(<App />);
  fireEvent.press(await screen.findByRole('button', { name: '查看工作区' }));
  fireEvent.press(await screen.findByRole('button', { name: workspace.name }));
  expect(await screen.findByText('Runner')).toBeOnTheScreen();
  expect(screen.getByText('在线')).toBeOnTheScreen();
  expect(fetchMock).toHaveBeenCalledWith(origin + '/api/runtimes', expect.objectContaining({
    headers: expect.objectContaining({ Authorization: 'Bearer device-token', 'X-Workspace-Slug': workspace.slug }),
  }));
  fetchMock.mockResolvedValueOnce(reply([]));
  fireEvent.press(screen.getByRole('button', { name: '刷新' }));
  expect(await screen.findByText('当前账号无权访问，或资源已移除。')).toBeOnTheScreen();
  expect(screen.queryByText('Desktop')).not.toBeOnTheScreen();
  expect(screen.queryByText('Runner')).not.toBeOnTheScreen();
});
