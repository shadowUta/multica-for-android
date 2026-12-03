import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState, BackHandler } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthError } from '../src/auth';
import { IssueScreen } from '../src/IssueScreen';
import { IssueResources } from '../src/IssueResources';
import { WorkspaceScreen } from '../src/WorkspaceScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const workspace = { id: 'ws', name: 'Fixture workspace', slug: 'fixture' };
const projects = ['a', 'b'].map((id) => ({
  id, workspace_id: workspace.id, title: 'Shared title', visibility: id === 'a' ? 'private' : 'public',
}));
function issue(id: string, projectId: string) {
  return {
    id, project_id: projectId, workspace_id: workspace.id, identifier: 'DEMO-' + id,
    title: projectId + ' issue', description: 'Readable body', status: 'todo', revision: 1,
    assignee_id: null, assignee_type: null,
  };
}
const storage = { read: async () => null, write: async () => {} };

test('workspace object search opens a document body, folder and member profile, then restores the submitted search',async()=>{
  const previous=AppState.currentState;
  AppState.currentState='active';
  const doc={id:'doc',workspace_id:workspace.id,title:'Handbook',revision:1,folder_id:'folder',content:'Turnip instructions'};
  const folder={id:'folder',workspace_id:workspace.id,title:'Turnip plans',parent_id:null};
  const user={id:'membership',user_id:'user',role:'member',workspace_id:workspace.id,name:'Turnip author',email:'reader@example.test'};
  const view={id:'turnip-view',workspace_id:workspace.id,name:'Turnip priority',owner_id:'user',visibility:'private',scope_type:'workspace',
    revision:1,definition_version:1,query:{},display:{}};
  const skill={id:'turnip-skill',workspace_id:workspace.id,name:'Turnip rules',created_by:'user',revision:1,content:'Source lines',files:[]};
  const chat={id:'turnip-chat',workspace_id:workspace.id,creator_id:'user',title:'Turnip conversation',status:'active',updated_at:'2026-12-01',unread_count:0};
  const visited:string[]=[];
  const request:WorkspaceConnection['request']=async(path)=>{
    visited.push(path);
    if(path==='/api/workspaces')return [workspace];
    if(path.endsWith('/members'))return [user];
    if(path==='/api/docs')return {docs:[doc],folders:[folder]};
    if(path==='/api/skills')return [skill];
    if(path==='/api/skills/'+skill.id)return skill;
    if(path.startsWith('/api/issue-views?'))return [view];
    if(path==='/api/issue-views/'+view.id)return view;
    if(path.startsWith('/api/issue-views/'+view.id+'/issues?'))return {issues:[],next_cursor:null,has_more:false};
    if(path==='/api/chat/sessions')return [chat];
    if(path==='/api/chat/sessions/'+chat.id+'/messages/page?limit=20')return {messages:[],limit:20,has_more:false,next_cursor:null};
    if(path==='/api/chat/sessions/'+chat.id)return chat;
    if(path.startsWith('/api/docs/search?'))return {docs:[{...doc,match_source:'content',matched_snippet:'Turnip instructions'}]};
    if(path.startsWith('/api/docs/doc?'))return doc;
    if(path.startsWith('/api/projects/search'))return {projects:[]};
    if(path.startsWith('/api/issues/search') || path.startsWith('/api/issues?'))return {issues:[],total:0};
    if(path==='/api/autopilots')return {autopilots:[]};
    if(path.includes('/member-chat/rooms'))return {rooms:[]};
    return [];
  };
  const app=render(<SafeAreaProvider initialMetrics={{frame:{x:0,y:0,width:390,height:780},insets:{top:0,bottom:0,left:0,right:0}}}>
    <WorkspaceScreen connection={{request,authenticateSocket(){},downloadAttachment:async()=>new Uint8Array(),downloadAttachmentFile:async()=>{throw Error();}}}
      origin="https://work.example.test" userId="user" storageFor={()=>storage} onClose={()=>{}}/>
  </SafeAreaProvider>);
  async function press(name:string) {
    const button=await app.findByRole('button',{name});
    await act(async()=>{fireEvent.press(button);});
  }
  try{
    await app.findByText(workspace.name);await press('打开导航');await press('工作区搜索');
    fireEvent.changeText(app.getByLabelText('搜索当前工作区'),'Turnip');await press('搜索');
    await press('文档 Handbook');
    await app.findByRole('button',{name:'返回搜索结果'});
    await press('返回搜索结果');expect(app.getByLabelText('搜索当前工作区')).toHaveDisplayValue('Turnip');
    await press('文件夹 Turnip plans');
    await app.findByRole('header',{name:'Turnip plans'});
    await press('返回搜索结果');
    await press('成员 Turnip author'); expect(await app.findByText(user.email)).toBeVisible();
    await press('返回搜索结果'); expect(await app.findByRole('button',{name:'文档 Handbook'})).toBeVisible();
    await press('Skill Turnip rules');expect(await app.findByText('Source lines')).toBeVisible();await press('返回搜索结果');
    await press('智能体会话 Turnip conversation');await waitFor(()=>expect(visited).toContain('/api/chat/sessions/'+chat.id));await press('返回搜索结果');
    await press('已保存视图 Turnip priority');await waitFor(()=>expect(visited.some(p=>p.startsWith('/api/issue-views/'+view.id+'/issues?'))).toBe(true));
    await press('返回搜索结果');
    fireEvent.changeText(app.getByLabelText('搜索当前工作区'),'新建议题');await press('搜索');
    await press('新建操作 新建议题');
    expect(await app.findByRole('header',{name:'新建议题'})).toBeVisible();
  }finally{app.unmount();AppState.currentState=previous;}
});

test('workspace search replaces delayed results and returns from typed targets to the submitted query', async () => {
  let finishOld: ((value: unknown) => void) | undefined;
  let denied = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, slug) => {
    if (path === '/api/workspaces') return [workspace];
    expect(slug).toBe(workspace.slug);
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/projects/b') return projects[1];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/issues?')) return { issues: [], total: 0 };
    if (path.startsWith('/api/issues/search')) {
      if (path.includes('q=old')) return new Promise((resolve) => { finishOld = resolve; });
      if (denied) throw new AuthError('forbidden');
      if (path.includes('q=paged')) {
        if (path.includes('offset=20')) throw new AuthError('server');
        return { issues: Array.from({ length: 20 }, (_, index) => issue(String(index + 10), 'b')) };
      }
      return { issues: [issue('2', 'b')] };
    }
    if (path.startsWith('/api/projects/search')) {
      expect(path).toContain('&include_archived=true');
      return { projects: [projects[1]] };
    }
    if (path === '/api/issues/2') return issue('2', 'b');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs') || path.includes('/comments?')) return [];
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
      userId="guest" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  await app.findByText(workspace.name);
  await press('打开导航');
  await press('工作区搜索');
  fireEvent.changeText(app.getByLabelText('搜索当前工作区'), 'old');
  await press('搜索');
  expect(finishOld).toBeDefined();
  fireEvent.changeText(app.getByLabelText('搜索当前工作区'), 'new & safe');
  await press('搜索');
  await act(async () => { finishOld?.({ issues: [issue('1', 'a')] }); });
  expect(app.queryByText('a issue')).toBeNull();
  expect(request.mock.calls.some(([path]) => path.includes('q=new%20%26%20safe'))).toBe(true);
  await press('议题 DEMO-2 b issue');
  await app.findByText('Readable body');
  await press('返回搜索结果');
  expect(app.getByLabelText('搜索当前工作区')).toHaveDisplayValue('new & safe');
  await press('项目 Shared title');
  await app.findByLabelText('搜索议题');
  await press('返回搜索结果');
  expect(app.getByLabelText('搜索当前工作区')).toHaveDisplayValue('new & safe');
  fireEvent.changeText(app.getByLabelText('搜索当前工作区'), 'paged');
  await press('搜索');
  await press('下一页搜索结果');
  await app.findByRole('alert');
  await press('上一页搜索结果');
  await app.findByRole('button', { name: '议题 DEMO-10 b issue' });
  expect(app.getByLabelText('搜索当前工作区')).toHaveDisplayValue('paged');
  fireEvent.changeText(app.getByLabelText('搜索当前工作区'), 'new & safe');
  await press('搜索');
  await app.findByRole('button', { name: '议题 DEMO-2 b issue' });
  denied = true;
  await press('刷新搜索结果');
  await app.findByRole('alert');
  expect(app.queryByRole('button', { name: '议题 DEMO-2 b issue' })).toBeNull();
  expect(app.queryByRole('button', { name: '项目 Shared title' })).toBeNull();
});

test('project board uses workflow order, server counts and cursors, retaining its page after a detail', async () => {
  let allowed = true;
  let failRows = false;
  let holdProjectRefresh = false;
  let finishProjectRefresh: (() => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method, _slug, body) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path.startsWith('/api/projects?')) return { projects: [projects[1]], total: 1, has_more: false };
    if (path === '/api/projects/b') {
      if (!allowed) throw new AuthError('forbidden');
      if (holdProjectRefresh) {
        holdProjectRefresh = false;
        return new Promise((resolve) => { finishProjectRefresh = () => resolve({ ...projects[1], workflow_id: 'workflow' }); });
      }
      return { ...projects[1], workflow_id: 'workflow' };
    }
    if (path.startsWith('/api/issues?')) return { issues: [], total: 0 };
    if (path === '/api/issue-statuses') return { statuses: [{ key: 'gate', name: '签核' }, { key: 'done', name: '完成' }] };
    if (path === '/api/issue-workflows') return { workflows: [{
      id: 'workflow', name: '自定工作流', project_ids: ['b'], workspace_id: workspace.id,
      steps: [{ status_key: 'done' }, { status_key: 'gate' }],
    }] };
    if (path === '/api/issues/table/groups') {
      expect(method).toBe('POST');
      expect(body).toMatchObject({ query: { scope: { kind: 'project', project_id: 'b' } }, group: { kind: 'status' } });
      return { groups: [{ key: 'status:gate', value: { kind: 'status', status: 'gate' }, count: 21 }], next_cursor: null };
    }
    if (path === '/api/issues/table/rows') {
      if (failRows) throw new AuthError('server');
      expect(body).toMatchObject({ group_key: 'status:gate', hierarchy: { enabled: false } });
      const { page } = body as { page: { cursor: string | null } };
      const last = page.cursor === 'server-cursor';
      const result = last ? [{ ...issue('21', 'b'), title: '第二页议题', status: 'gate' }] :
        Array.from({ length: 20 }, (_, index) => ({ ...issue(String(index + 1), 'b'), status: 'gate' }));
      return { group_key: 'status:gate', parent_id: null, branch_total: result.length,
        rows: result.map((issue) => ({ issue })), next_cursor: last ? null : 'server-cursor' };
    }
    if (path === '/api/issues/21') return { ...issue('21', 'b'), title: '第二页议题', status: 'gate' };
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs') || path.includes('/comments?')) return [];
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
      userId="guest" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  await app.findByText(workspace.name);
  await press('打开导航');
  await press('项目');
  await press('Shared title · 项目 · b');
  await press('切换到看板');
  await app.findByText('工作流 · 自定工作流');
  await app.findByText('此状态组没有议题。');
  await press('状态组 · 完成 · 0');
  await press('签核，21 项议题');
  await press('下一页状态组');
  await press('DEMO-21 · 第二页议题');
  await app.findByText('Readable body');
  await press('返回议题列表');
  await app.findByRole('button', { name: 'DEMO-21 · 第二页议题' });
  await app.findByRole('button', { name: '上一页状态组' });
  expect(app.getByRole('button', { name: '状态组 · 签核 · 21' })).toBeVisible();
  await press('上一页状态组');
  failRows = true;
  await press('下一页状态组');
  await app.findByRole('button', { name: '刷新状态组' });
  expect(app.getByText('工作流 · 自定工作流')).toBeVisible();
  expect(app.getByRole('button', { name: '状态组 · 签核 · 21' })).toBeVisible();

  holdProjectRefresh = true;
  await press('刷新项目');
  expect(finishProjectRefresh).toBeDefined();
  allowed = false;
  failRows = false;
  await press('刷新状态组');
  await waitFor(() => expect(app.queryByText('工作流 · 自定工作流')).toBeNull());
  await act(async () => { finishProjectRefresh?.(); });
  expect(app.queryByRole('button', { name: '状态组 · 签核 · 21' })).toBeNull();
  expect(app.queryByRole('button', { name: '上一页状态组' })).toBeNull();
  expect(app.queryByText('第二页议题')).toBeNull();
});

test('related issues recheck the edge and target, then return to the expanded source', async () => {
  let removed = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/issues?')) return { issues: [issue('1', 'a')], total: 1 };
    if (path === '/api/issues/1') return issue('1', 'a');
    if (path === '/api/issues/2') return { ...issue('2', 'b'), parent_issue_id: '1' };
    if (path === '/api/issues/1/children') return { issues: [{ ...issue('2', 'b'), parent_issue_id: '1' }] };
    if (path === '/api/issues/1/duplicates') return { duplicate_of: null, duplicates: removed ? [] : [issue('3', 'b')] };
    if (path === '/api/issues/1/attachments') return [{
      id: 'att', issue_id: '1', workspace_id: 'ws', filename: 'notes.txt', size_bytes: 4, content_type: 'text/plain',
    }];
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs') || path.includes('/comments?')) return [];
    throw new Error(path);
  });
  const downloadAttachment = jest.fn<WorkspaceConnection['downloadAttachment']>(async () => new Uint8Array([110, 111, 116, 101]));
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={{ request, downloadAttachment, downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>(),
      authenticateSocket: jest.fn() }}
      userId="guest" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  await app.findByText(workspace.name);
  await press('打开导航');
  await press('议题');
  await press('DEMO-1 · a issue · 待办');
  await press('附件与关联');
  await press('打开附件 notes.txt');
  await app.findByText('note');
  expect(downloadAttachment.mock.calls).toEqual([[workspace.slug, 'att', 4, expect.anything()]]);
  await press('关闭附件预览');
  await press('打开子议题 DEMO-2 b issue');
  await press('返回原议题');
  await app.findByRole('button', { name: '收起附件与关联' });
  await app.findByRole('button', { name: '打开重复项 DEMO-3 b issue' });
  removed = true;
  await press('打开重复项 DEMO-3 b issue');
  await app.findByText('当前账号无权打开，或资源已移除。');
  await app.findByText('暂无重复关联。');
  expect(request.mock.calls.some(([path]) => path === '/api/issues/3')).toBe(false);
});

test.each([true, false])('attachment visibility is rechecked before inline preview or staged file handoff, inline=%s', async (inline) => {
  let visible = true;
  let finish: (() => void) | undefined;
  const file = { id: 'att', issue_id: '1', workspace_id: 'ws', filename: 'fixture.dat',
    size_bytes: inline ? 4 : 21 * 1024 * 1024, content_type: inline ? 'text/plain' : 'application/octet-stream' };
  const staged = { open: jest.fn(), discard: jest.fn() };
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path.endsWith('/attachments')) return visible ? [file] : [];
    if (path.endsWith('/children')) return { issues: [] };
    if (path.endsWith('/duplicates')) return { duplicates: [], duplicate_of: null };
    throw new Error(path);
  });
  const connection: WorkspaceConnection = {
    request, authenticateSocket: jest.fn(),
    downloadAttachment: jest.fn<WorkspaceConnection['downloadAttachment']>(
      () => new Promise((resolve) => { finish = () => resolve(new Uint8Array([1, 2, 3, 4])); })),
    downloadAttachmentFile: jest.fn<WorkspaceConnection['downloadAttachmentFile']>(
      () => new Promise((resolve) => { finish = () => resolve(staged); })),
  };
  const active = { id: '1', projectId: 'a', title: 'Issue', identifier: 'DEMO-1', status: 'todo', statusName: '',
    assigneeId: '', assigneeType: '', assignmentKnown: true };
  const app = render(<IssueResources workspace={workspace} connection={connection} invalidation={0}
    issue={active} disabled={false} onIssue={jest.fn()} refreshIssue={async () => active} />);
  fireEvent.press(await app.findByRole('button', { name: '打开附件 fixture.dat' }));
  await waitFor(() => expect(finish).toBeDefined());
  visible = false;
  await act(async () => { finish?.(); });
  await app.findByText('当前账号无权打开，或资源已移除。');
  expect(app.queryByRole('button', { name: '关闭附件预览' })).toBeNull();
  expect(staged.open).not.toHaveBeenCalled();
  if (!inline) expect(staged.discard).toHaveBeenCalledTimes(1);
});

test('project pages and issue filters use server scope, ignoring an earlier project response', async () => {
  let finishA: ((value: unknown) => void) | undefined;
  let revoked = false;
  let wrongProject = false;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/workspaces') return [workspace];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/projects?')) {
      return path.endsWith('offset=0')
        ? { projects: projects.slice(0, 1), total: 2, has_more: true }
        : { projects: projects.slice(1), total: 2, has_more: false };
    }
    if (path === '/api/projects/a') return projects[0];
    if (path === '/api/projects/b') {
      if (revoked) throw new AuthError('missing');
      return projects[1];
    }
    if (path.startsWith('/api/issues?')) {
      if (path.endsWith('project_id=a')) return new Promise((resolve) => { finishA = resolve; });
      if (!path.endsWith('project_id=b')) throw new Error(path);
      return { issues: [issue('2', wrongProject ? 'a' : 'b')], total: 1 };
    }
    if (path === '/api/issues/2') return issue('2', 'b');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs') || path.includes('/comments?')) return [];
    throw new Error(path);
  });
  const app = render(<SafeAreaProvider initialMetrics={{
    frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
  }}>
    <WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
      userId="member" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
  </SafeAreaProvider>);
  async function press(name: string) {
    const button = await app.findByRole('button', { name });
    await act(async () => { fireEvent.press(button); });
  }
  await app.findByText(workspace.name);
  await press('打开导航');
  await press('项目');
  await press('Shared title · 私有项目 · a');
  await app.findByLabelText('搜索议题');
  expect(finishA).toBeDefined();
  await press('打开导航');
  await press('项目');
  await press('下一页项目');
  expect(request.mock.calls.some(([path]) => path === '/api/projects?limit=30&offset=1')).toBe(true);
  await press('Shared title · 项目 · b');
  await app.findByRole('button', { name: 'DEMO-2 · b issue · 待办' });
  await act(async () => { finishA?.({ issues: [issue('1', 'a')], total: 1 }); });
  expect(app.queryByText('a issue')).toBeNull();
  expect(app.getByRole('button', { name: '新建议题' })).toBeEnabled();

  await press('状态 · 全部状态');
  await press('待办');
  fireEvent.changeText(app.getByLabelText('搜索议题'), 'b issue');
  await press('搜索');
  await press('DEMO-2 · b issue · 待办');
  await app.findByText('Readable body');
  await press('返回议题列表');
  expect(app.getByLabelText('搜索议题')).toHaveDisplayValue('b issue');
  expect(app.getByRole('button', { name: '状态 · 待办' })).toBeEnabled();
  expect(request.mock.calls.some(([path]) =>
    path === '/api/issues?limit=30&offset=0&q=b%20issue&statuses=todo&project_id=b')).toBe(true);

  wrongProject = true;
  await press('刷新');
  await app.findByText('无法读取数据，请检查服务或稍后重试。');
  expect(app.queryByText('a issue')).toBeNull();
  expect(app.queryByText('b issue')).toBeNull();
  revoked = true;
  await press('刷新项目');
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByLabelText('搜索议题')).toBeNull();
  expect(app.getByRole('button', { name: '全部议题' })).toBeEnabled();
});

test('a guest can read and page discussions while run access is denied', async () => {
  let finishRuns: (() => void) | undefined;
  let commentsDenied = false;
  const author = 'discussion-author-with-a-long-account-identifier';
  const timestamp = '2026-11-26T10:00:00.123456Z';
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, _slug, _body, headers) => {
    if (path === '/api/issues/1') return issue('1', 'a');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return new Promise((_, reject) => {
      finishRuns = () => reject(new AuthError('forbidden'));
    });
    if (path.includes('/comments?')) {
      if (commentsDenied) throw new AuthError('forbidden');
      if (path.includes('before_id=root')) {
        return [{ id: 'old', issue_id: '1', content: 'Older discussion' }];
      }
      headers?.({ get: (name) => name.endsWith('-Id') ? 'root' : '2026-11-26T10:00:00Z' });
      return [
        { id: 'root', issue_id: '1', content: '', deleted_at: '2026-11-26T10:00:00Z' },
        { id: 'reply', issue_id: '1', content: 'Visible reply', parent_id: 'root', author_id: author, created_at: timestamp },
      ];
    }
    throw new Error(path);
  });
  const app = render(<IssueScreen workspace={workspace} connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
    userId="guest" issueId="1" projectId="a" runId="" onRun={jest.fn()} invalidation={0}
    dispatchStorage={storage} storageKey="fixture" devicesFresh={true} setDispatching={jest.fn()} onInvalidate={jest.fn()} />);
  await app.findByText('Visible reply');
  expect(app.getByText('Readable body')).toBeVisible();
  expect(app.getByText('已删除的评论')).toBeVisible();
  const localTime = new Date('2026-11-26T10:00:00.123Z').toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  });
  expect(app.getByLabelText([author, '回复已删除的评论', localTime].join('，'))).toBeVisible();
  expect(app.queryByText(timestamp)).toBeNull();
  await act(async () => { finishRuns?.(); });
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText('暂无运行记录。')).toBeNull();
  expect(app.queryByRole('button', { name: '确认并派发' })).toBeNull();
  fireEvent.press(app.getByRole('button', { name: '更早的讨论' }));
  await app.findByText('Older discussion');
  expect(app.queryByText('Visible reply')).toBeNull();
  commentsDenied = true;
  fireEvent.press(app.getByRole('button', { name: '刷新讨论' }));
  await waitFor(() => expect(app.getAllByText('当前账号无权访问，或资源已移除。')).toHaveLength(2));
  expect(app.queryByText('Older discussion')).toBeNull();
  expect(app.queryByText('暂无评论。')).toBeNull();
  expect(request.mock.calls.filter(([, method]) => method === 'PUT' || method === 'POST')).toHaveLength(0);
});

test.each([false, true])('a move suppresses fresh discussion and run data with run detail open=%s', async (runOpen) => {
  let moved = false;
  let releaseIssue: ((value: ReturnType<typeof issue>) => void) | undefined;
  const runId = 'original-run';
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/issues/1') {
      if (moved) return new Promise((resolve) => { releaseIssue = resolve; });
      return issue('1', 'a');
    }
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [{
      id: moved && !runOpen ? 'moved-run' : runId, issue_id: '1', workspace_id: workspace.id, status: 'completed',
    }];
    if (path.includes('/comments?')) return [{ id: 'root', issue_id: '1', content: moved ? 'B comment' : 'A comment' }];
    if (path.endsWith('/messages')) return [{
      seq: 1, task_id: runId, issue_id: '1', type: 'text', content: moved ? 'B output' : 'A output',
    }];
    throw new Error(path);
  });
  const props = {
    workspace, connection: { request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }, userId: 'member', issueId: '1',
    projectId: 'a', runId: runOpen ? runId : '', onRun: jest.fn(), dispatchStorage: storage, storageKey: 'fixture',
    devicesFresh: true, setDispatching: jest.fn(), onInvalidate: jest.fn(),
  };
  const app = render(<IssueScreen {...props} invalidation={0} />);
  await app.findByText(runOpen ? 'A output' : 'A comment');
  const oldRun = runOpen ? undefined : await app.findByRole('button', { name: '成功 · original-run' });
  await app.findByRole('button', { name: '刷新' });
  request.mockClear();
  moved = true;
  await act(async () => {
    app.rerender(<IssueScreen {...props} invalidation={1} />);
    if (oldRun) fireEvent.press(oldRun);
  });
  await waitFor(() => {
    expect(releaseIssue).toBeDefined();
    expect(request.mock.calls.some(([path]) => path.endsWith('/task-runs'))).toBe(true);
    if (!runOpen) expect(request.mock.calls.some(([path]) => path.includes('/comments?'))).toBe(true);
  });
  if (runOpen) expect(request.mock.calls.some(([path]) => path.endsWith('/messages'))).toBe(false);
  expect(app.queryByText(runOpen ? 'B output' : 'B comment')).toBeNull();
  expect(app.queryByRole('button', { name: '成功 · moved-run' })).toBeNull();
  expect(props.onRun).not.toHaveBeenCalled();
  await act(async () => {
    const first = releaseIssue;
    releaseIssue = undefined;
    first?.(issue('1', 'b'));
  });
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText(runOpen ? 'A output' : 'A comment')).toBeNull();
  expect(app.queryByText(runOpen ? 'B output' : 'B comment')).toBeNull();
  expect(app.queryByText('Readable body')).toBeNull();
  expect(app.queryByRole('button', { name: '成功 · original-run' })).toBeNull();
  expect(props.onRun).not.toHaveBeenCalled();
  expect(request.mock.calls.every(([, method]) => method === 'GET')).toBe(true);
  if (releaseIssue) await act(async () => { releaseIssue?.(issue('1', 'b')); });
});

test.each(['forbidden', 'missing'] as const)(
  'a pending open is canceled as soon as history returns %s, before the issue recheck', async (kind) => {
    const run = { id: 'prior-run', workspace_id: workspace.id, issue_id: '1', status: 'completed', result: 'Cached result' };
    let denied = false;
    let holdIssue = false;
    const pending: Array<(row: ReturnType<typeof issue>) => void> = [];
    const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
      if (path === '/api/issues/1') {
        if (holdIssue) return new Promise((resolve) => { pending.push(resolve); });
        return issue('1', 'a');
      }
      if (path.endsWith('/active-task')) return { tasks: [] };
      if (path.endsWith('/task-runs')) {
        if (denied) throw new AuthError(kind);
        return [run];
      }
      if (path.includes('/comments?')) return [{ id: 'thread', issue_id: '1', content: 'Allowed discussion' }];
      if (path.endsWith('/messages')) return [];
      throw new Error(path);
    });
    const onRun = jest.fn();
    const app = render(<IssueScreen workspace={workspace} connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
      userId="member" issueId="1" projectId="a" runId="" onRun={onRun} invalidation={0}
      dispatchStorage={storage} storageKey="fixture" devicesFresh={true} setDispatching={jest.fn()} onInvalidate={jest.fn()} />);
    await app.findByText('Allowed discussion');
    const row = await app.findByRole('button', { name: '成功 · prior-run' });
    await app.findByRole('button', { name: '刷新' });
    holdIssue = true;
    fireEvent.press(row);
    expect(pending).toHaveLength(1);
    denied = true;
    await act(async () => { fireEvent.press(app.getByRole('button', { name: '刷新运行历史' })); });
    expect(app.getByText('当前账号无权访问，或资源已移除。')).toBeVisible();
    expect(app.queryByRole('button', { name: '成功 · prior-run' })).toBeNull();
    expect(app.getByText('Readable body')).toBeVisible();
    expect(app.getByText('Allowed discussion')).toBeVisible();
    await act(async () => { pending.shift()?.(issue('1', 'a')); });
    expect(pending).toHaveLength(1);
    expect(onRun).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([path]) => path.endsWith('/messages'))).toBe(false);
    holdIssue = false;
    await act(async () => { pending.shift()?.(issue('1', 'a')); });
  },
);

test.each(['history-denied', 'output-denied', 'record-removed'] as const)(
  'closes a visible run and suppresses its pending output when %s', async (failure) => {
    const run = { id: 'prior-run', workspace_id: workspace.id, issue_id: '1', status: 'completed', result: 'Cached result' };
    let changed = false;
    let finishOutput: (() => void) | undefined;
    let outputReads = 0;
    const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
      if (path === '/api/issues/1') return issue('1', 'a');
      if (path.endsWith('/active-task')) return { tasks: [] };
      if (path.endsWith('/task-runs')) {
        if (changed && failure === 'history-denied') throw new AuthError('missing');
        return changed && failure === 'record-removed' ? [] : [run];
      }
      if (path.endsWith('/messages')) {
        const output = [{ id: 'message', task_id: run.id, issue_id: '1', seq: 1, type: 'text', content: 'Late output' }];
        if (++outputReads === 1) return [{ ...output[0], content: 'Authorized output' }];
        return new Promise((resolve, reject) => {
          finishOutput = () => failure === 'output-denied' ? reject(new AuthError('forbidden')) : resolve(output);
        });
      }
      if (path.includes('/comments?')) return [{ id: 'root', issue_id: '1', content: 'Allowed discussion' }];
      throw new Error(path);
    });
    const onRun = jest.fn();
    const props = {
      workspace, connection: { request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }, userId: 'member', issueId: '1', projectId: 'a',
      onRun, invalidation: 0, dispatchStorage: storage, storageKey: 'fixture', devicesFresh: true,
      setDispatching: jest.fn(), onInvalidate: jest.fn(),
    };
    const app = render(<IssueScreen {...props} runId={run.id} />);
    await app.findByText('Cached result');
    fireEvent.press(app.getByRole('button', { name: '刷新输出' }));
    await waitFor(() => expect(finishOutput).toBeDefined());
    changed = true;
    if (failure !== 'output-denied') {
      await act(async () => { fireEvent.press(app.getByRole('button', { name: '刷新运行历史' })); });
      expect(onRun).toHaveBeenCalledWith('');
      expect(app.queryByText('Cached result')).toBeNull();
    }
    await act(async () => { finishOutput?.(); });
    expect(onRun).toHaveBeenCalledWith('');
    expect(app.queryByText('Late output')).toBeNull();
    expect(app.queryByText('Authorized output')).toBeNull();
    expect(app.queryByText('Cached result')).toBeNull();
    app.rerender(<IssueScreen {...props} runId="" />);
    await app.findByText('Allowed discussion');
    expect(app.getByText('Readable body')).toBeVisible();
    expect(app.queryByRole('button', { name: '成功 · prior-run' })).toBeNull();
    expect(request.mock.calls.filter(([path]) => path.endsWith('/messages'))).toHaveLength(2);
  },
);

test('an output already in flight is discarded if the issue moves before it returns', async () => {
  let projectId = 'a';
  let finishOutput: (() => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/issues/1') return issue('1', projectId);
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [{ id: 'run', issue_id: '1', workspace_id: workspace.id, status: 'completed' }];
    if (path.endsWith('/messages')) return new Promise((resolve) => {
      finishOutput = () => resolve([{ seq: 1, task_id: 'run', issue_id: '1', type: 'text', content: 'Moved output' }]);
    });
    throw new Error(path);
  });
  const app = render(<IssueScreen workspace={workspace} connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
    userId="member" issueId="1" projectId="a" runId="run" onRun={jest.fn()} invalidation={0}
    dispatchStorage={storage} storageKey="fixture" devicesFresh={true} setDispatching={jest.fn()} onInvalidate={jest.fn()} />);
  await waitFor(() => expect(finishOutput).toBeDefined());
  projectId = 'b';
  await act(async () => { finishOutput?.(); });
  await app.findByText('当前账号无权访问，或资源已移除。');
  expect(app.queryByText('Moved output')).toBeNull();
  expect(app.queryByText('Run ID run')).toBeNull();
  expect(request.mock.calls.filter(([path]) => path.endsWith('/messages'))).toHaveLength(1);
});

test.each([
  { currentId: '', outcome: 'forbidden' },
  { currentId: 'run-b', outcome: 'missing' },
  { currentId: 'run-b', outcome: 'success' },
  { currentId: 'run-a', outcome: 'missing' },
] as const)('discards old output $outcome after leaving it for "$currentId"', async ({ currentId, outcome }) => {
  const run = (id: string) => ({
    id, workspace_id: workspace.id, issue_id: '1', status: 'completed', result: `Result ${id}`,
  });
  const output = (id: string, content: string) => [{ seq: 1, task_id: id, issue_id: '1', type: 'text', content }];
  let history = [run('run-a'), run('run-b')];
  let finishOld: (() => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path) => {
    if (path === '/api/issues/1') return issue('1', 'a');
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return history;
    if (path.includes('/comments?')) return [{ id: 'root', issue_id: '1', content: 'Allowed discussion' }];
    if (path === '/api/tasks/run-a/messages' && !finishOld) {
      return new Promise((resolve, reject) => {
        finishOld = () => outcome === 'success' ? resolve(output('run-a', 'Old output')) : reject(new AuthError(outcome));
      });
    }
    if (path === `/api/tasks/${currentId}/messages`) return output(currentId, 'Current output');
    throw new Error(path);
  });
  const onRun = jest.fn();
  const props = {
    workspace, connection: { request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }, userId: 'member', issueId: '1', projectId: 'a',
    onRun, invalidation: 0, dispatchStorage: storage, storageKey: 'fixture', devicesFresh: true,
    setDispatching: jest.fn(), onInvalidate: jest.fn(),
  };
  const app = render(<IssueScreen {...props} runId="run-a" />);
  await waitFor(() => expect(finishOld).toBeDefined());
  const survivingRun = currentId || 'run-b';
  history = [run(survivingRun)];
  app.rerender(<IssueScreen {...props} runId="" />);
  await app.findByText('Allowed discussion');
  await act(async () => { fireEvent.press(app.getByRole('button', { name: '刷新运行历史' })); });
  if (currentId) {
    app.rerender(<IssueScreen {...props} runId={currentId} />);
    await app.findByText('Current output');
  }
  request.mockClear();
  await act(async () => { finishOld?.(); });
  expect(request).not.toHaveBeenCalled();
  expect(onRun).not.toHaveBeenCalled();
  expect(app.queryByText('Old output')).toBeNull();
  expect(app.queryByText('当前账号无权访问，或资源已移除。')).toBeNull();
  if (currentId) {
    expect(app.getByText('Current output')).toBeVisible();
    expect(app.getByText(`Result ${currentId}`)).toBeVisible();
    app.rerender(<IssueScreen {...props} runId="" />);
  }
  expect(app.getByRole('button', { name: `成功 · ${survivingRun}` })).toBeEnabled();
  expect(app.getByText('Readable body')).toBeVisible();
  await app.findByText('Allowed discussion');
});

test('Android back restores the project directory page and switching workspaces resets it', async () => {
  const second = { id: 'ws-2', name: 'Second workspace', slug: 'second' };
  const request = jest.fn<WorkspaceConnection['request']>(async (path, _method, slug) => {
    if (path === '/api/workspaces') return [workspace, second];
    if (path === '/api/runtimes' || path === '/api/agents') return [];
    if (path === '/api/issue-statuses') return { statuses: [] };
    if (path.startsWith('/api/issues?')) return { issues: [], total: 0 };
    if (path === '/api/projects/b') return projects[1];
    if (path === '/api/projects?limit=30&offset=0' && slug === second.slug) {
      return { projects: [{ ...projects[0], id: 'other', workspace_id: second.id }], total: 1, has_more: false };
    }
    if (path === '/api/projects?limit=30&offset=0') return { projects: [projects[0]], total: 2, has_more: true };
    if (path === '/api/projects?limit=30&offset=1') return { projects: [projects[1]], total: 2, has_more: false };
    throw new Error(path);
  });
  const back = jest.spyOn(BackHandler, 'addEventListener');
  try {
    const app = render(<SafeAreaProvider initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 780 }, insets: { top: 0, bottom: 0, left: 0, right: 0 },
    }}>
      <WorkspaceScreen connection={{ request, downloadAttachment: async () => new Uint8Array(0), downloadAttachmentFile: async () => { throw new Error('Unexpected download'); }, authenticateSocket: jest.fn() }}
        userId="member" origin="https://example.test" storageFor={() => storage} onClose={jest.fn()} />
    </SafeAreaProvider>);
    async function press(name: string) {
      const button = await app.findByRole('button', { name });
      await act(async () => { fireEvent.press(button); });
    }
    await app.findByText(workspace.name);
    await press('打开导航');
    await press('项目');
    await press('下一页项目');
    await press('Shared title · 项目 · b');
    await app.findByLabelText('搜索议题');
    request.mockClear();
    const listener = back.mock.calls.at(-1)?.[1];
    const event = {} as Parameters<NonNullable<typeof listener>>[0];
    await act(async () => { expect(listener?.(event)).toBe(true); });
    await app.findByRole('button', { name: 'Shared title · 项目 · b' });
    expect(request.mock.calls.filter(([path]) => path.startsWith('/api/projects?')).map(([path]) => path))
      .toEqual(['/api/projects?limit=30&offset=1']);
    await press('打开导航');
    await press('工作区管理');
    await press('切换工作区');
    await press(second.name);
    await press('打开导航');
    await press('项目');
    await app.findByRole('button', { name: 'Shared title · 私有项目 · other' });
    await press('打开导航');
    await press('工作区管理');
    await press('切换工作区');
    await press(workspace.name);
    await press('打开导航');
    await press('项目');
    await app.findByRole('button', { name: 'Shared title · 私有项目 · a' });
    expect(app.queryByRole('button', { name: 'Shared title · 项目 · b' })).toBeNull();
  } finally {
    back.mockRestore();
  }
});
