import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { WorkspaceInvitationInbox } from '../src/WorkspaceInvitationInbox';
import { WorkspaceScreen, type WorkspaceNavigation } from '../src/WorkspaceScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'work', slug: 'studios', name: '设计协作' };
const actor = { id: 'me', email: 'new@example.invalid' };
const invitation = {
  id: 'inv', workspace_id: workspace.id, workspace_name: workspace.name, role: 'guest',
  inviter_name: '李老师', invitee_email: actor.email, invitee_user_id: null,
  expires_at: '2099-01-09T00:00:00Z', status: 'pending',
};
const accept = '接受并进入「设计协作」';
function connection(request: WorkspaceConnection['request']): WorkspaceConnection {
  const unused = async (): Promise<never> => { throw new Error('Unexpected transfer'); };
  return { request, authenticateSocket() {}, downloadAttachment: unused, downloadAttachmentFile: unused };
}
function inbox(request: WorkspaceConnection['request'], openAccepted = jest.fn(async (_id: string) => true)) {
  const view = render(<WorkspaceInvitationInbox connection={connection(request)} userId={actor.id} email={actor.email}
    onBack={() => {}} onBusy={() => {}} openAccepted={openAccepted} />);
  return { view, openAccepted };
}
async function press(view: ReturnType<typeof render>, name: string) {
  const button = await view.findByRole('button', { name });
  await act(async () => { fireEvent.press(button); });
}

test('a signed-in account without a workspace opens a pre-registration email invitation and enters its refreshed workspace', async () => {
  let joined = false;
  let directoryAfterJoin = 0;
  const calls: string[] = [];
  const transport = connection(async (path, method, slug) => {
    if (path === '/api/workspaces') {
      if (joined) directoryAfterJoin++;
      return joined ? [workspace] : [];
    }
    if (path.startsWith('/api/invitations')) {
      expect(slug).toBeUndefined();
      calls.push((method || 'GET') + ' ' + path);
      if (path === '/api/invitations') return joined ? [] : [invitation];
      if (path === '/api/invitations/inv/accept' && method === 'POST') {
        joined = true;
        return { workspace_id: workspace.id, user_id: actor.id };
      }
      throw Error('Unexpected invitation request');
    }
    return [];
  });
  const navigation: WorkspaceNavigation = {};
  const view = render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 800 },
    insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <WorkspaceScreen connection={transport} userId={actor.id} userEmail={actor.email.toUpperCase()} origin="https://fixture.invalid"
      storageFor={() => ({ read: async () => null, write: async () => {} })} navigation={navigation} />
  </SafeAreaProvider>);
  await view.findByText('当前账号暂无可访问的工作区。');
  await press(view, '收到的工作区邀请');
  await view.findByText('加入后可访问受邀项目。');
  await press(view, accept);
  await waitFor(() => expect(navigation.selected).toBe(workspace.id));
  expect(directoryAfterJoin).toBeGreaterThanOrEqual(1);
  expect(calls.filter(call => call.startsWith('POST'))).toEqual(['POST /api/invitations/inv/accept']);
  await view.findByText(workspace.name);
});

test('decline requires confirmation, reads the final status, and leaves the account in its inbox', async () => {
  let declined = false;
  let writes = 0;
  const { view, openAccepted } = inbox(async (path, method) => {
    if (path === '/api/invitations') return declined ? [] : [invitation];
    if (path.endsWith('/decline') && method === 'POST') { writes++; declined = true; return null; }
    return { ...invitation, status: 'declined' };
  });
  await press(view, '拒绝「设计协作」的邀请');
  await press(view, '取消拒绝');
  expect(writes).toBe(0);
  await press(view, '拒绝「设计协作」的邀请');
  await press(view, '确认拒绝「设计协作」的邀请');
  await view.findByText('已拒绝「设计协作」的邀请。');
  await view.findByText('没有待处理的工作区邀请。');
  expect(writes).toBe(1);
  expect(openAccepted).not.toHaveBeenCalled();
});

test('a lost reply is reconciled from the account receipt and retried workspace list without resending accept', async () => {
  let posts = 0;
  let reads = 0;
  const openAccepted = jest.fn(async (_id: string) => true).mockResolvedValueOnce(false);
  const { view } = inbox(async (path, method) => {
    if (path === '/api/invitations') return posts ? [] : [invitation];
    if (method === 'POST') { posts++; throw new AuthError('network'); }
    if (++reads === 1) throw new AuthError('network');
    return { ...invitation, status: 'accepted' };
  }, openAccepted);
  await press(view, accept);
  await view.findByText('暂时无法读取邀请结果。恢复连接后可核对结果。');
  await press(view, '核对「设计协作」的结果');
  await view.findByText('邀请已接受，暂时无法打开工作区。请核对结果以重新读取工作区列表。');
  await press(view, '核对「设计协作」的结果');
  expect(openAccepted).toHaveBeenCalledTimes(2);
  expect(posts).toBe(1);
});

test('a stale decline returning 204 does not claim that an invitation accepted on another device was declined', async () => {
  const { view, openAccepted } = inbox(async (path, method) => {
    if (path === '/api/invitations') return [invitation];
    if (method === 'POST') return null;
    return { ...invitation, status: 'accepted' };
  });
  await press(view, '拒绝「设计协作」的邀请');
  await press(view, '确认拒绝「设计协作」的邀请');
  await view.findByText('该邀请已接受，可从工作区列表进入。');
  expect(openAccepted).not.toHaveBeenCalled();
});

test('invitation contents for a different recipient cannot become actionable', async () => {
  const { view, openAccepted } = inbox(async () => [{ ...invitation, invitee_email: 'other@example.invalid', invitee_user_id: 'other' }]);
  await view.findByText('当前账号无权访问，或资源已移除。');
  expect(view.queryByRole('button', { name: accept })).toBeNull();
  expect(view.queryByText(workspace.name)).toBeNull();
  expect(openAccepted).not.toHaveBeenCalled();
});

test('a revoked invitation reports loss of access and offers no workspace navigation', async () => {
  let writes = 0;
  const { view, openAccepted } = inbox(async (path, method) => {
    if (path === '/api/invitations') return writes ? [] : [invitation];
    if (method === 'POST') writes++;
    throw new AuthError('missing');
  });
  await press(view, accept);
  await view.findByText('当前账号已无法查看这份邀请，邀请可能已撤回。');
  expect(writes).toBe(1);
  expect(openAccepted).not.toHaveBeenCalled();
});
