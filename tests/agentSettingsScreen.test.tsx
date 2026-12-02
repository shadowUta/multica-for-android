import { beforeEach, afterEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import * as api from '../src/agentSettings';
import * as catalogApi from '../src/agentModelCatalog';
import { AgentSettingsScreen } from '../src/AgentSettingsScreen';
import { TeamScreen } from '../src/TeamScreen';
import { AuthError } from '../src/auth';
import type { WorkspaceConnection } from '../src/workspaces';

const originalState = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  jest.restoreAllMocks();
  AppState.currentState = originalState;
});
const base: api.AgentSettings = {
  id: 'agent-1',
  workspaceId: 'ws',
  ownerId: 'alice',
  updatedAt: '2026-12-02T11:00:00Z',
  canEdit: true,
  archived: false,
  name: '写作助手',
  description: '协助校对稿件',
  instructions: '校对日期。',
  systemInstructions: '保留原文。',
  model: '',
  thinkingLevel: '',
  serviceTier: '',
  runtimeId: 'rt-a',
  maxConcurrentTasks: 6,
  visibility: 'workspace',
  permissionMode: 'public_to',
  invocationTargets: [
    { type: 'member', id: 'bob' },
    { type: 'team', id: 'editors' },
  ],
};
const options = [
  { id: 'rt-a', name: '安卓运行设备', provider: 'local' },
  { id: 'rt-q', name: '云智能体设备', provider: 'qoder_cloud' },
];
function setup() {
  const memory = new Map<string, string>();
  const unused = async (): Promise<never> => {
    throw new Error('Unexpected transfer');
  };
  const connection: WorkspaceConnection = {
    request: unused,
    downloadAttachment: unused,
    downloadAttachmentFile: unused,
    authenticateSocket() {},
  };
  const workspace = { id: 'ws', name: '团队', slug: 'demo' };
  const devices = {
    agents: [
      { id: base.id, name: base.name, description: base.description, callable: true, runtimeId: 'rt-a' },
    ],
    runtimes: [
      { id: 'rt-a', name: '安卓运行设备', status: 'online', device: 'Android', selectable: true, lastSeen: '' },
    ],
  };
  const props = {
    scope: { workspace, connection, userId: 'alice' },
    origin: 'https://demo.invalid',
    storageFor: (key: string) => ({
      read: async () => memory.get(key) ?? null,
      write: async (value: string) => {
        memory.set(key, value);
      },
    }),
    refreshCatalog: jest.fn(async () => ({ data: devices })),
    onCreated: jest.fn<(id: string) => void>(),
    invalidation: 0,
  };
  return { props, devices, memory };
}

test('team cards expose the device, role, description and authorized creation action', async () => {
  jest.spyOn(api, 'canCreateAgent').mockResolvedValue(true);
  const { props, devices } = setup();
  const open = jest.fn();
  const catalog = {
    data: devices,
    error: undefined,
    loading: false,
    updated: 1,
    refresh: props.refreshCatalog,
    getCurrent: () => ({ epoch: 0 }),
    revoke: () => {},
  };
  const app = render(
    <TeamScreen
      {...props.scope}
      origin={props.origin}
      storageFor={props.storageFor}
      catalog={catalog}
      invalidation={0}
      open={open}
      changePage={() => {}}
    />,
  );
  fireEvent.press(await app.findByRole('button', { name: '新建智能体' }));
  expect(open).toHaveBeenCalledWith({ kind: 'agent-create' });
  expect(app.getByText(base.description)).toBeTruthy();
  fireEvent.press(app.getByRole('button', { name: '写作助手，安卓运行设备 · 可调用' }));
  expect(open).toHaveBeenCalledWith({
    kind: 'agent',
    scope: { agentId: base.id, runtimeId: undefined },
    cursors: [''],
  });
});

test('creating validates runtime, concurrency and Unicode description, then opens confirmed agent', async () => {
  jest.spyOn(api, 'canCreateAgent').mockResolvedValue(true);
  jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue(options);
  const create = jest.spyOn(api, 'createConfiguredAgent').mockResolvedValue(base);
  const { props } = setup();
  const app = render(<AgentSettingsScreen {...props} />);
  await app.findByRole('radio', { name: '安卓运行设备' });
  expect(app.getByRole('radio', { name: '云智能体设备' })).toBeDisabled();
  expect(app.getByRole('button', { name: '创建智能体' })).toBeDisabled();
  fireEvent.changeText(app.getByLabelText('智能体名称'), '新助手');
  fireEvent.press(app.getByRole('radio', { name: '安卓运行设备' }));
  fireEvent.changeText(app.getByLabelText('并发任务上限'), '51');
  expect(app.getByRole('button', { name: '创建智能体' })).toBeDisabled();
  fireEvent.changeText(app.getByLabelText('并发任务上限'), '3');
  fireEvent.changeText(app.getByLabelText('描述'), '📝'.repeat(256));
  expect(app.getByText('描述最多 255 个字符。')).toBeTruthy();
  fireEvent.changeText(app.getByLabelText('描述'), '📝'.repeat(255));
  fireEvent.press(app.getByRole('button', { name: '创建智能体' }));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith(base.id));
  expect(create).toHaveBeenCalledTimes(1);
  expect(create.mock.calls[0][1]).toEqual({
    name: '新助手',
    runtimeId: 'rt-a',
    instructions: '',
    description: '📝'.repeat(255),
    model: '',
    thinkingLevel: '',
    maxConcurrentTasks: 3,
  });
});

test('read-only agent shows its scope and system instructions, and loss of access hides its configuration', async () => {
  const read = jest
    .spyOn(api, 'readAgentSettings')
    .mockResolvedValue({ ...base, canEdit: false, ownerId: 'other' });
  const runtimes = jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue(options);
  const { props } = setup();
  const app = render(<AgentSettingsScreen {...props} agentId={base.id} />);
  await app.findByText('调用范围 · 指定成员 1 人、指定团队 1 个');
  expect(app.getByText('只读')).toBeTruthy();
  expect(app.getByText('保留原文。')).toBeTruthy();
  expect(app.queryByRole('button', { name: '保存配置' })).toBeNull();
  expect(runtimes).not.toHaveBeenCalled();
  read.mockRejectedValue(new AuthError('forbidden'));
  app.rerender(<AgentSettingsScreen {...props} agentId={base.id} invalidation={1} />);
  await app.findByText(/当前账号无权访问/);
  expect(app.queryByText(base.instructions)).toBeNull();
  expect(app.queryByText(base.name)).toBeNull();
});

test('same-second remote updates preserve a draft; reviewing the new base is read-only until explicitly saved', async () => {
  let server = { ...base };
  jest.spyOn(api, 'readAgentSettings').mockImplementation(async () => server);
  jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue(options);
  const save = jest
    .spyOn(api, 'saveAgentSettings')
    .mockImplementation(async (_scope, current, patch) => (server = { ...current, ...patch }));
  const { props } = setup();
  const app = render(<AgentSettingsScreen {...props} agentId={base.id} />);
  await waitFor(() => expect(app.getByLabelText('工作指令')).toBeEnabled());
  fireEvent.changeText(app.getByLabelText('工作指令'), '保留日期并审查拼写。');
  server = { ...server, description: '另一位编辑刚更新的描述。' };
  app.rerender(<AgentSettingsScreen {...props} agentId={base.id} invalidation={1} />);
  await app.findByText('草稿编辑后服务端配置已变更。');
  expect(app.getByRole('button', { name: '保存配置' })).toBeDisabled();
  expect(app.getByText('校对日期。')).toBeTruthy();
  fireEvent.press(app.getByRole('button', { name: '以最新配置继续编辑' }));
  expect(app.getByLabelText('工作指令').props.value).toBe('保留日期并审查拼写。');
  expect(save).not.toHaveBeenCalled();
  fireEvent.press(app.getByRole('button', { name: '保存配置' }));
  await app.findByText('配置已保存。');
  expect(save.mock.calls[0][1].description).toBe('另一位编辑刚更新的描述。');
  expect(save.mock.calls[0][2]).toEqual({ instructions: '保留日期并审查拼写。' });
});

test('an uncertain creation is reconciled after reopening without a second create', async () => {
  let pending = false;
  jest.spyOn(api, 'canCreateAgent').mockResolvedValue(true);
  jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue(options);
  jest.spyOn(api, 'readAgentCreation').mockImplementation(async () => pending);
  const write = jest.spyOn(api, 'createConfiguredAgent').mockImplementation(async () => {
    pending = true;
    throw new api.AgentWriteUncertain();
  });
  const read = jest.spyOn(api, 'recoverAgentCreation').mockResolvedValue(base);
  const { props } = setup();
  const view = <AgentSettingsScreen {...props} />;
  const app = render(view);
  fireEvent.press(await app.findByRole('radio', { name: '安卓运行设备' }));
  fireEvent.changeText(app.getByLabelText('智能体名称'), '新助手');
  fireEvent.press(app.getByRole('button', { name: '创建智能体' }));
  await app.findByRole('button', { name: '核对创建结果' });
  app.unmount();
  const reopened = render(view);
  fireEvent.press(await reopened.findByRole('button', { name: '核对创建结果' }));
  await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith(base.id));
  expect(read).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(1);
});

test('creating is unavailable for a guest and a bound Qoder model remains read-only', async () => {
  const { props } = setup();
  jest.spyOn(api, 'canCreateAgent').mockResolvedValue(false);
  const create = jest.spyOn(api, 'createConfiguredAgent');
  const app = render(<AgentSettingsScreen {...props} />);
  await app.findByText('当前工作区角色没有创建智能体的权限。');
  expect(app.queryByRole('button', { name: '创建智能体' })).toBeNull();
  expect(create).not.toHaveBeenCalled();
  jest.spyOn(api, 'readAgentSettings').mockResolvedValue({ ...base, runtimeId: 'rt-q', model: 'managed' });
  const runtimes = jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue(options);
  app.rerender(<AgentSettingsScreen {...props} agentId={base.id} />);
  await app.findByText('模型由绑定的 Qoder Cloud 智能体管理。');
  expect(app.getByRole('button', {name:'选择模型，managed'})).toBeDisabled();
  expect(app.getByLabelText('工作指令')).toBeEnabled();
  expect(runtimes).toHaveBeenCalledWith(expect.anything(), base.ownerId);
});

test('offers only advertised model and per-model effort values and saves their literal IDs', async () => {
  jest.spyOn(api, 'readAgentSettings').mockResolvedValue(base);
  jest.spyOn(api, 'listAgentRuntimes').mockResolvedValue([{id:'rt-a',name:'Device',provider:'codex'}]);
  const noTiers = { tiers: [], explicitStandard:false, defaultLevel:'', preferred:false };
  jest.spyOn(catalogApi,'readAgentModelCatalog').mockResolvedValue({runtimeId:'rt-a',supported:true,models:[
    {...noTiers,id:'reasoning',label:'Reasoning',levels:[{value:'low',label:'Low'},{value:'high',label:'High'}]},
    {...noTiers,id:'basic',label:'Basic',levels:[]},
  ]});
  const write = jest.spyOn(api,'saveAgentSettings').mockResolvedValue({...base,model:'reasoning',thinkingLevel:'high'});
  const {props}=setup();
  const app=render(<AgentSettingsScreen {...props} agentId={base.id}/>);
  const model = await app.findByRole('button',{name:'选择模型，使用运行设备默认模型'});
  await waitFor(()=>expect(model).toBeEnabled());
  expect(app.getByRole('button',{name:'选择思考深度，使用模型默认深度'})).toBeDisabled();
  fireEvent.press(model); fireEvent.press(app.getByRole('radio',{name:'Reasoning'}));
  fireEvent.press(app.getByRole('button',{name:'选择思考深度，使用模型默认深度'}));
  fireEvent.press(app.getByRole('radio',{name:'High'}));
  fireEvent.press(app.getByRole('button',{name:'选择模型，Reasoning'}));
  fireEvent.press(app.getByRole('radio',{name:'Basic'}));
  expect(app.getByRole('button',{name:'选择思考深度，使用模型默认深度'})).toBeDisabled();
  fireEvent.press(app.getByRole('button',{name:'选择模型，Basic'})); fireEvent.press(app.getByRole('radio',{name:'Reasoning'}));
  fireEvent.press(app.getByRole('button',{name:'选择思考深度，使用模型默认深度'})); fireEvent.press(app.getByRole('radio',{name:'High'}));
  fireEvent.press(app.getByRole('button',{name:'保存配置'}));
  await waitFor(()=>expect(write).toHaveBeenCalledWith(expect.anything(),base,{model:'reasoning',thinkingLevel:'high'},expect.anything()));
});

test('an older local draft still opens when it has no thinkingLevel property',async()=>{
  jest.spyOn(api,'readAgentSettings').mockResolvedValue(base);
  jest.spyOn(api,'listAgentRuntimes').mockResolvedValue(options);
  const {props,memory}=setup();
  const first=render(<AgentSettingsScreen {...props} agentId={base.id}/>);
  fireEvent.changeText(await first.findByLabelText('工作指令'),'Retained draft');
  await waitFor(()=>expect([...memory.values()].some(value=>value.includes('Retained draft'))).toBe(true));
  first.unmount();
  for(const [key,raw] of memory) {
    const entry=JSON.parse(raw);
    if(entry?.fields) { delete entry.fields.thinkingLevel; memory.set(key,JSON.stringify(entry)); }
  }
  const reopened=render(<AgentSettingsScreen {...props} agentId={base.id}/>);
  await reopened.findByDisplayValue('Retained draft');
  expect(reopened.getByRole('button',{name:'保存配置'})).toBeEnabled();
});
