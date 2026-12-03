import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { ChatTurnControls } from '../src/ChatTurnControls';
import * as api from '../src/chatTurns';
import type { WorkspaceConnection } from '../src/workspaces';
const scope = {
  connection: {} as WorkspaceConnection,
  workspace: { id: 'ws', slug: 'qa' },
  userId: 'a',
  sessionId: 'c',
};
const state = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = state;
  jest.restoreAllMocks();
});
test('an explicit edit pulls back one follow-up and opens the recoverable drafts', async () => {
  const q = {
    head: 'head',
    status: 'running',
    steer: true,
    queue: true,
    reason: '',
    items: [{ id: 'item', messageId: 'm', text: '继续整理', wakeup: '' }],
  };
  jest.spyOn(api, 'pendingTurns').mockResolvedValue(q);
  const change = jest.spyOn(api, 'changeQueue').mockResolvedValue({ ...q, items: [] });
  jest
    .spyOn(api, 'readTurnRestores')
    .mockResolvedValue([{ id: 'r', task: 'item', content: '取回的正文', files: [] }]);
  const restore = jest.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const changed = jest.fn();
  const view = render(
    <ChatTurnControls
      scope={scope}
      disabled={false}
      canImport
      onRestore={restore}
      onSteer={() => {}}
      changed={changed}
    />
  );
  fireEvent.press(view.getByText('会话任务'));
  fireEvent.press(await view.findByText('取回编辑'));
  expect(change).not.toHaveBeenCalled();
  fireEvent.press(view.getByText('确认取回编辑'));
  expect(await view.findByText('取回的正文')).toBeTruthy();
  await waitFor(() => expect(change).toHaveBeenCalledWith(scope, q, 'item', 'edit', expect.any(Function)));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(restore).not.toHaveBeenCalled();
});
test('steering selects only an active capability-bearing head without sending anything', async () => {
  jest
    .spyOn(api, 'pendingTurns')
    .mockResolvedValue({ head: 'head', status: 'running', steer: true, queue: true, reason: '', items: [] });
  const steer = jest.fn();
  const changed = jest.fn();
  const view = render(
    <ChatTurnControls
      scope={scope}
      disabled={false}
      canImport
      onRestore={async () => {}}
      onSteer={steer}
      changed={changed}
    />
  );
  fireEvent.press(view.getByText('会话任务'));
  fireEvent.press(await view.findByText('向正在生成的回复补充说明'));
  expect(steer).toHaveBeenCalledWith('head');
  expect(changed).not.toHaveBeenCalled();
});
