import { expect, jest, test } from '@jest/globals';
import { act, renderHook } from '@testing-library/react-native';
import { PermissionsAndroid } from 'react-native';
import { useWorkspaceNotifications } from '../src/WorkspaceNotifications';
import * as adapter from '../src/workspaceNoticeNative';
import type { WorkspaceConnection } from '../src/workspaces';

test('background notices require a user choice and release the previous workspace before switching accounts', async () => {
  const choices = new Set<string>();
  let event = () => {};
  let opened = '';
  const native: adapter.WorkspaceNoticeNative = {
    enabled: key => choices.has(key),
    bind: jest.fn<adapter.WorkspaceNoticeNative['bind']>((key, _origin, _workspace, _slug, _user, _auth, _version, enable) => {
      if (enable) choices.add(key);
      return choices.has(key);
    }),
    disable: jest.fn<adapter.WorkspaceNoticeNative['disable']>(key => { choices.delete(key); }), release: jest.fn(),
    consumeOpen: key => { if (opened !== key) return false; opened = ''; return true; },
    addListener: (_type, listener) => { event = listener; return { remove() {} }; },
  };
  const module = jest.spyOn(adapter, 'getWorkspaceNoticeNative').mockReturnValue(native);
  const permit = jest.spyOn(PermissionsAndroid, 'request').mockResolvedValue(PermissionsAndroid.RESULTS.GRANTED);
  const unused = async (): Promise<never> => { throw new Error('Unexpected HTTP'); };
  const connection: WorkspaceConnection = { request: unused, downloadAttachment: unused, downloadAttachmentFile: unused,
    authenticateSocket: send => send('synthetic-auth-frame') };
  const onOpen = jest.fn();
  const workspace = { id: 'w', slug: 'ordinary' };
  const view = renderHook(({ user }: { user: string }) =>
    useWorkspaceNotifications(connection, 'https://local.example.invalid', workspace, user, onOpen),
  { initialProps: { user: 'first' } });
  try {
    expect(native.bind).not.toHaveBeenCalled();
    await act(async () => { await view.result.current.toggle(); });
    expect(view.result.current.enabled).toBe(true);
    const key = [...choices][0];
    opened = 'foreign'; act(event); expect(onOpen).not.toHaveBeenCalled();
    opened = key; act(event); act(event); expect(onOpen).toHaveBeenCalledTimes(1);
    await act(async () => { await view.result.current.toggle(); });
    expect(native.disable).toHaveBeenCalledWith(key);
    expect(view.result.current.enabled).toBe(false);
    await act(async () => { await view.result.current.toggle(); });
    view.rerender({ user: 'second' });
    expect(native.release).toHaveBeenCalledWith(key);
    expect(choices.size).toBe(1);
  } finally {
    view.unmount(); module.mockRestore(); permit.mockRestore();
  }
});
