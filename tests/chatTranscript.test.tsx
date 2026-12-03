import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { AuthError } from '../src/auth';
import { WorkspaceChatAccess } from '../src/chatAccess';
import { ChatScreen } from '../src/PersonalScreens';
import { ChatComposer } from '../src/ChatComposer';
import type { makeChatDelivery } from '../src/chatDelivery';
import * as picker from '../src/attachmentSelection';
import type { WorkspaceConnection } from '../src/workspaces';

function testScope() {
  const entries = new Map<string,string>();
  return {origin:'https://workspace.test',userId:'member',workspace:{id:'team'},sessionId:'chat',
    storageFor:(key:string)=>({read:async()=>entries.get(key)??null,write:async(value:string)=>{entries.set(key,value);}})};
}

function setup(pending = false, files = false) {
  const origin = 'https://workspace.example.invalid';
  const workspace = { id: '42202611-2700-4000-8000-000000000042', slug: 'alpha' };
  const userId = 'member';
  const sessionId = 'ad129459-5c5e-45c4-9c3a-d11296bf32c5';
  const attempt = '8dc14505-d52f-43db-b356-a7a81029fbd8';
  const stamp = '2026-11-29T12:00:00Z';
  const session = { id: sessionId, title: '展览筹备', status: 'active', updated_at: stamp, unread_count: 0,
    workspace_id: workspace.id, creator_id: userId };
  const path = '/api/chat/sessions/' + sessionId;
  const file = { id: '93000000-0000-4000-8000-000000000006', name: 'labels.txt', mime: 'text/plain', size: 3 };
  let fileVisible = true;
  const message = (i: number) => ({ id: 'm' + i, chat_session_id: sessionId,
    role: files && i === 20 ? 'user' : 'assistant',
    content: files && i === 20 ? `[labels.txt](/api/attachments/${file.id}/download)` : '展签 ' + i, created_at: stamp,
    attachments: files && fileVisible && i === 20 ? [{ id: file.id, workspace_id: workspace.id, chat_session_id: sessionId,
      chat_message_id: 'm20', filename: file.name, content_type: file.mime, size_bytes: file.size }] : [] });
  let firstLatestMessage = 1;
  const request = jest.fn<WorkspaceConnection['request']>(async (route, method, _slug, body) => {
    if (route === '/api/chat/sessions') return [session];
    if (route === path) return session;
    if (route === path + '/messages' && method === 'POST') {
      if (files) return { message_id: sessionId, task_id: attempt, supports_queue: true, queued: true, attachment_ids: [file.id] };
      expect(body).toEqual({ content: '', submission_id: attempt });
      throw new AuthError('conflict', {
        status: 409, body: { error: 'submission_id was already accepted with a different payload' },
      });
    }
    if (route.includes('before_id=m1')) return { messages: [message(0)], limit: 20, has_more: false };
    if (route.startsWith(path + '/messages/page?')) return { messages: Array.from({ length: 20 }, (_, i) => message(i + firstLatestMessage)),
      limit: 20, has_more: true, next_cursor: { id: 'm' + firstLatestMessage, created_at: stamp } };
    throw new Error(route);
  });
  const journals = new Map<string,string>();
  const upload = jest.fn<NonNullable<WorkspaceConnection['uploadAttachment']>>(async () => file);
  const download = jest.fn<WorkspaceConnection['downloadAttachment']>(async () => new Uint8Array([97, 98, 99]));
  const app = render(<ChatScreen connection={{ request, authenticateSocket: jest.fn(),
    canUploadAttachment: () => files, uploadAttachment: upload, downloadAttachment: download,
    downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>() }}
    workspace={workspace} origin={origin} userId={userId} sessionId={sessionId} fontScale={1}
    storageFor={(scope) => ({
      read: async () => journals.get(scope) ?? (pending && scope.startsWith('chat.') ? JSON.stringify({ scope, id: attempt }) : null),
      write: async (value) => { journals.set(scope,value); },
    })}
    invalidation={0} onOpen={jest.fn()} access={new WorkspaceChatAccess()} />);
  async function press(name: string) {
    const button = app.getByRole('button', { name });
    await act(async () => fireEvent.press(button));
  }
  function latestReads() {
    return request.mock.calls.filter(([route]) => route.startsWith(path + '/messages/page?') && !route.includes('before_id=')).length;
  }
  return { app, press, request, latestReads, advanceLatestPage: () => { firstLatestMessage++; },
    file, upload, download, hideFile: () => { fileVisible = false; } };
}

test.each([true, false])('a temporary read error during upload keeps the verified ID or releases an uncertain selection (receipt %s)', async verified => {
  const file = { id: '93000000-0000-4000-8000-000000000006', name: 'labels.txt', mime: 'text/plain', size: 3 };
  let finish!: () => void;
  type Delivery = ReturnType<typeof makeChatDelivery>;
  const upload = jest.fn<Delivery['upload']>(() => new Promise((resolve, reject) => {
    finish = () => verified ? resolve(file) : reject(new AuthError('network'));
  }));
  const submit = jest.fn<Delivery['submit']>().mockResolvedValue('sent');
  const delivery = { upload, submit, canAttach: true, load: async () => [], reconcile: jest.fn<Delivery['reconcile']>(), retry: jest.fn<Delivery['retry']>() };
  const choose = jest.spyOn(picker, 'pickAttachments').mockResolvedValue([{ ...file, id: 'native-stage' }]);
  const discard = jest.spyOn(picker, 'discardAttachment').mockImplementation(() => {});
  const scope = testScope();
  const view = (canSend: boolean) => <ChatComposer scope={scope} delivery={delivery} canSend={canSend} privateFiles
    active archived={false} shortKeyboard={false} afterSent={() => {}} afterReconcile={() => {}} />;
  try {
    const app = render(view(true));
    fireEvent.press(await app.findByRole('button', { name: '展开聊天工具' }));
    fireEvent.press(app.getByRole('button', { name: '选择聊天附件' }));
    await app.findByRole('button', { name: '移除附件' });
    fireEvent.press(app.getByRole('button', { name: '发送消息' }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    app.rerender(view(false));
    await act(async () => finish());
    expect(discard).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
    app.rerender(view(true));
    if (verified) {
      fireEvent.press(app.getByRole('button', { name: '发送消息' }));
      await app.findByText('消息已发送。');
      expect(submit.mock.calls[0][0].attachmentIds).toEqual([file.id]);
    } else {
      expect(app.getByRole('button', { name: '发送消息' })).toBeDisabled();
      expect(app.queryByRole('button', { name: '移除附件' })).toBeNull();
    }
    expect(upload).toHaveBeenCalledTimes(1);
  } finally { choose.mockRestore(); discard.mockRestore(); }
});

test('a multi-file retry keeps successful uploads and submits only one message', async () => {
  const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002'];
  const files = ids.map((_, index) => ({ id: 'local-' + index, name: index + '.txt', mime: 'text/plain', size: 2 }));
  type Delivery = ReturnType<typeof makeChatDelivery>;
  const upload = jest.fn<Delivery['upload']>()
    .mockResolvedValueOnce({ ...files[0], id: ids[0] }).mockRejectedValueOnce(new AuthError('network'))
    .mockResolvedValueOnce({ ...files[1], id: ids[1] });
  const submit = jest.fn<Delivery['submit']>().mockResolvedValue('sent');
  const delivery = { upload, submit, canAttach: true, load: async () => [], reconcile: jest.fn<Delivery['reconcile']>(), retry: jest.fn<Delivery['retry']>() };
  const choose = jest.spyOn(picker, 'pickAttachments').mockResolvedValueOnce(files).mockResolvedValueOnce([files[1]]);
  const app = render(<ChatComposer scope={testScope()} delivery={delivery} active archived={false} canSend shortKeyboard={false}
    afterSent={() => {}} afterReconcile={() => {}} />);
  try {
    fireEvent.press(await app.findByRole('button', { name: '展开聊天工具' }));
    fireEvent.press(app.getByRole('button', { name: '选择聊天附件' }));
    await app.findByText('1.txt');
    fireEvent.press(app.getByRole('button', { name: '发送消息' }));
    await app.findByText(/其他工作区成员可能读取/);
    expect(upload).not.toHaveBeenCalled();
    fireEvent.press(app.getByRole('button', { name: '确认发送这些文件' }));
    await app.findByText(/1.txt 上传未确认/);
    expect(submit).not.toHaveBeenCalled();
    fireEvent.press(app.getByRole('button', { name: '展开聊天工具' }));
    fireEvent.press(app.getByRole('button', { name: '选择聊天附件' }));
    await app.findByText('1.txt');
    fireEvent.press(app.getByRole('button', { name: '发送消息' }));
    fireEvent.press(await app.findByRole('button', { name: '确认发送这些文件' }));
    await app.findByText('消息已发送。');
    expect(upload.mock.calls.map(([file]) => file.id)).toEqual(['local-0', 'local-1', 'local-1']);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit.mock.calls[0][0].attachmentIds).toEqual(ids);
  } finally { choose.mockRestore(); }
});

test('selecting a chat file leaves it local until send, binds the uploaded ID once, and checks incoming files against their message', async () => {
  const { app, press, request, file, upload, download, hideFile } = setup(false, true);
  const choose = jest.spyOn(picker, 'pickAttachments').mockResolvedValue([{ ...file, id: 'native-stage' }]);
  const discard = jest.spyOn(picker, 'discardAttachment').mockImplementation(() => {});
  try {
    await app.findByRole('button', { name: '展开聊天工具' });
    await press('展开聊天工具');
    await press('选择聊天附件');
    await app.findByRole('button', { name: '移除附件' });
    expect(upload).not.toHaveBeenCalled();
    const send = app.getByRole('button', { name: '发送消息' });
    await act(async () => { fireEvent.press(send); fireEvent.press(send); });
    expect(upload).not.toHaveBeenCalled();
    await press('确认发送这些文件');
    await app.findByText('消息已发送，正在等待智能体处理。');
    expect(upload).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledTimes(1);
    const posts = request.mock.calls.filter(([, method]) => method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][3]).toMatchObject({ content: `[labels.txt](/api/attachments/${file.id}/download)`, attachment_ids: [file.id] });
    await app.findByRole('button', { name: '下载附件 labels.txt' });
    expect(app.queryByText(new RegExp('/api/attachments/' + file.id + '/download'))).toBeNull();
    hideFile();
    await press('打开附件 labels.txt');
    await waitFor(() => expect(app.queryByRole('button', { name: '打开附件 labels.txt' })).toBeNull());
    expect(download).not.toHaveBeenCalled();
  } finally {
    choose.mockRestore();
    discard.mockRestore();
  }
});

test('returning to the latest page fetches new messages and preserves the draft across pagination', async () => {
  const { app, press, request, latestReads, advanceLatestPage } = setup();
  const input = await app.findByLabelText('聊天消息');
  expect(within(app.getByTestId('issue-detail-pane')).queryByLabelText('聊天消息')).toBeNull();
  fireEvent.changeText(input, '待补充');
  await press('更早的消息');
  await app.findByText('展签 0');
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  const readsBeforeLatest = latestReads();
  advanceLatestPage();
  await press('回到最新');
  await waitFor(() => expect(app.getByText('展签 21')).toBeOnTheScreen());
  expect(latestReads()).toBe(readsBeforeLatest + 1);
  expect(app.queryByText('展签 0')).toBeNull();
  expect(app.getByLabelText('聊天消息').props.value).toBe('待补充');
  expect(request.mock.calls.some(([, method]) => method === 'POST')).toBe(false);
});

test('confirming an older send refreshes the latest data without leaving the history page', async () => {
  const { app, press, request, latestReads } = setup(true);
  await app.findByText('展签 20');
  await press('更早的消息');
  await app.findByText('展签 0');
  await app.findByRole('button', { name: '核对发送结果' });
  const readsBeforeReceipt = latestReads();

  await press('核对发送结果');
  await app.findByText('消息已发送。');

  expect(latestReads()).toBe(readsBeforeReceipt + 1);
  expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
  expect(app.getByText('展签 0')).toBeOnTheScreen();
  expect(app.queryByText('展签 20')).toBeNull();
});

test('sidebar navigation restores only the scoped unsent chat and a late receipt preserves newer text',async()=>{
  const first='a0000000-0000-4000-8000-000000000001',second='a0000000-0000-4000-8000-000000000002';
  const original='b0000000-0000-4000-8000-000000000001',other='b0000000-0000-4000-8000-000000000002';
  const values=new Map<string,string>();
  const storageFor=(key:string)=>({read:async()=>values.get(key)??null,write:async(value:string)=>{values.set(key,value);}});
  let finish=()=>{};
  const pending=new Promise<void>(done=>{finish=done;});
  function open(sessionId=first,userId='alice',workspaceId=original,origin='https://qa.test') {
    const makeSession=(id:string)=>({id,title:'Conversation '+id.slice(-1),status:'active',updated_at:'2026-11-29T12:00:00Z',
      unread_count:0,workspace_id:workspaceId,creator_id:userId});
    const path='/api/chat/sessions/'+sessionId;
    const request=jest.fn<WorkspaceConnection['request']>(async(route,method)=>{
      if (route==='/api/chat/sessions') return [makeSession(first),makeSession(second)];
      if (route===path) return makeSession(sessionId);
      if (route.startsWith(path+'/messages/page?')) return {messages:[],limit:20,has_more:false};
      if (route===path+'/messages' && method==='POST') {
        await pending;
        return {message_id:first,task_id:second,supports_queue:true,queued:true};
      }
      throw Error(route);
    });
    const connection:WorkspaceConnection={request,authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),downloadAttachmentFile:async()=>{throw Error();}};
    const access=new WorkspaceChatAccess();
    const props={workspace:{id:workspaceId,slug:'team'},connection,origin,userId,sessionId,fontScale:1,storageFor,invalidation:0,onOpen:()=>{},access};
    const view=render(<ChatScreen {...props} />);
    const field=async()=>{await waitFor(()=>expect(view.getByLabelText('聊天消息').props.editable).toBe(true));return view.getByLabelText('聊天消息');};
    return {view,request,field,props};
  }
  let page=open();
  fireEvent.changeText(await page.field(),'Original planning');
  page.view.rerender(<ChatScreen {...page.props} visible={false} />);
  page.view.rerender(<ChatScreen {...page.props} visible />);
  expect((await page.field()).props.value).toBe('Original planning');
  page.view.unmount();
  for (const [session,user,work,origin] of [[second,'alice',original,'https://qa.test'],[first,'bob',original,'https://qa.test'],
      [first,'alice',other,'https://qa.test'],[first,'alice',original,'https://other.test']]) {
    page=open(session,user,work,origin);
    expect((await page.field()).props.value).toBe('');
    expect(page.view.getByRole('button',{name:'发送消息'})).toBeDisabled();
    expect(page.request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(0); page.view.unmount();
  }
  page=open(); expect((await page.field()).props.value).toBe('Original planning');
  fireEvent.press(page.view.getByRole('button',{name:'发送消息'}));
  await waitFor(()=>expect(page.request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(1));
  const call=page.request.mock.calls.find(([,method])=>method==='POST')!;
  expect(call[0]).toBe('/api/chat/sessions/'+first+'/messages');
  expect(call[3]).toMatchObject({content:'Original planning'});
  page.view.unmount();
  const another=open(second);
  fireEvent.changeText(await another.field(),'Other conversation stays intact');
  await act(async()=>finish());
  expect(another.view.getByLabelText('聊天消息').props.value).toBe('Other conversation stays intact');
  expect(another.request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(0); another.view.unmount();
  page=open(); expect((await page.field()).props.value).toBe('');
  expect(page.request.mock.calls.filter(([,method])=>method==='POST')).toHaveLength(0);
});
