import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { InboxBulkRead } from '../src/InboxBulkRead';
import type { WorkspaceConnection } from '../src/workspaces';

test('bulk read scopes confirmation to the chosen workspace and sends one request even on a double tap', async () => {
  let finish!: (data: unknown) => void;
  const request = jest.fn<WorkspaceConnection['request']>(() => new Promise(resolve => { finish = resolve; }));
  const props = { connection: { request } as unknown as WorkspaceConnection, unread: 3, disabled: false, refresh: jest.fn(async () => {}) };
  const workspace = { id: 'one', slug: 'alpha' };
  const app = render(<InboxBulkRead {...props} workspace={workspace} />);
  fireEvent.press(app.getByRole('button', { name: '全部标为已读' }));
  app.rerender(<InboxBulkRead {...props} workspace={{ id: 'two', slug: 'beta' }} issueId="issue" />);
  expect(app.queryByRole('button', { name: '确认已读' })).toBeNull();
  fireEvent.press(app.getByRole('button', { name: '标记此议题通知为已读' }));
  const confirm = app.getByRole('button', { name: '确认已读' });
  await act(async () => { fireEvent.press(confirm); fireEvent.press(confirm); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith('/api/inbox/issues/issue/read', 'POST', 'beta');
  await act(async () => { finish({ count: 2 }); });
  expect(app.getByText('已标记 2 条通知。')).toBeTruthy();
  expect(props.refresh).toHaveBeenCalledTimes(1);
});
