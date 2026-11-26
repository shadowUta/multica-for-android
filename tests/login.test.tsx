import { beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fetch as expoFetch } from 'expo/fetch';
import { getItemAsync, setItemAsync } from 'expo-secure-store';
import React from 'react';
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
  fetchMock.mockReset();
  getItem.mockReset();
  setItem.mockReset();
  getItem.mockResolvedValue(JSON.stringify({ origin }));
  setItem.mockResolvedValue(undefined);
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
