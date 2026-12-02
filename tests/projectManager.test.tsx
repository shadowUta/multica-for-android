import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { AuthError } from '../src/auth';
import { ProjectManager, type ProjectManagerProps } from '../src/ProjectManager';
import * as api from '../src/projectManagement';
import type { WorkspaceConnection } from '../src/workspaces';

jest.mock('../src/projectManagement', () => {
  const actual = jest.requireActual<typeof import('../src/projectManagement')>('../src/projectManagement');
  return {
    ...actual, readProjectOptions: jest.fn(), readProjectSettings: jest.fn(), readProjectCreation: jest.fn(),
    createManagedProject: jest.fn(), updateManagedProject: jest.fn(), setProjectArchived: jest.fn(),
    recoverProjectCreation: jest.fn(), confirmProjectCreation: jest.fn(), listProjectCreationCandidates: jest.fn(),
    dismissProjectCreation: jest.fn(),
  };
});

const base: api.ProjectSettings = {
  ...api.emptyProjectFields, id: 'project-a', workspaceId: 'workspace-a', creatorId: 'alice', creatorType: 'member',
  title: '季度工作', description: '旧说明', updatedAt: '2026-12-01T10:00:00Z', archivedAt: '',
  canEdit: true, canManageAccess: true,
};
const originalState = AppState.currentState;
beforeEach(() => {
  for (const method of Object.values(api)) if (jest.isMockFunction(method)) method.mockReset();
  AppState.currentState = 'active';
  jest.mocked(api.readProjectOptions).mockResolvedValue({
    canCreate: true, members: [{ id: 'alice', name: '小林' }], agents: [{ id: 'bot', name: '助理' }],
  });
  jest.mocked(api.readProjectCreation).mockResolvedValue(false);
  jest.mocked(api.readProjectSettings).mockResolvedValue(base);
});
afterEach(() => { AppState.currentState = originalState; });

function scenario() {
  const storage = new Map<string, string>();
  const unused = async (): Promise<never> => { throw new Error('Unexpected transport'); };
  const connection: WorkspaceConnection = {
    request: unused, downloadAttachment: unused, downloadAttachmentFile: unused, authenticateSocket() {},
  };
  const props: ProjectManagerProps = {
    userId: 'alice', origin: 'https://fixture.test', connection, workspace: { id: 'workspace-a', slug: 'demo' },
    storageFor: key => ({
      read: async () => storage.get(key) ?? null,
      write: async value => { storage.set(key, value); },
    }),
    invalidation: 0, onBack: jest.fn(), onBusy: jest.fn(), onSaved: jest.fn(),
  };
  function open(overrides: Partial<ProjectManagerProps> = {}) {
    const view = render(<ProjectManager {...props} {...overrides} />);
    const press = async (name: string) => {
      const button = await view.findByRole('button', { name });
      await act(async () => { fireEvent.press(button); });
    };
    const choose = async (name: string) => {
      const radio = await view.findByRole('radio', { name });
      await act(async () => { fireEvent.press(radio); });
    };
    const field = async (label: string) => {
      await waitFor(() => expect(view.getByLabelText(label).props.editable).toBe(true));
      return view.getByLabelText(label);
    };
    const fill = async (label: string, value: string) => { fireEvent.changeText(await field(label), value); };
    return { view, press, choose, field, fill };
  }
  return { open, props };
}

test('creates from the scoped draft with dates, private visibility, project status and typed lead, sending a double tap once', async () => {
  let finish: ((project: api.ProjectSettings) => void) | undefined;
  const create = jest.mocked(api.createManagedProject).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const { open, props } = scenario();
  const page = open();
  await page.fill('项目名称', '  客户支持  ');
  await page.fill('开始日期', '2026-02-30');
  await page.view.findByRole('alert');
  expect(page.view.getByRole('button', { name: '创建项目' })).toBeDisabled();
  await page.fill('开始日期', '2026-02-28');
  await page.press('项目状态 · 已计划');
  await page.choose('进行中');
  await page.press('项目负责人 · 未指定');
  await page.choose('智能体 · 助理');
  await page.press('可见性 · 工作区可见');
  await page.choose('私有项目');
  const button = page.view.getByRole('button', { name: '创建项目' });
  fireEvent.press(button); fireEvent.press(button);
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0][1]).toMatchObject({
    title: '客户支持', startDate: '2026-02-28', status: 'in_progress', leadType: 'agent', leadId: 'bot', visibility: 'private',
  });
  expect(props.onBusy).toHaveBeenLastCalledWith(true);
  await act(async () => { finish!(base); });
  expect(props.onBusy).toHaveBeenLastCalledWith(false);
  expect(props.onSaved).toHaveBeenCalledWith(base.id, 'created');
  page.view.unmount();
  expect(await open().field('项目名称')).toHaveDisplayValue('');
});

test('preserves a rejected edit for only the original account, workspace, origin and project', async () => {
  jest.mocked(api.readProjectSettings).mockResolvedValue({ ...base, title: ' 旧名称 ' });
  jest.mocked(api.updateManagedProject).mockRejectedValue(new AuthError('request'));
  const { open, props } = scenario();
  const edit = { projectId: base.id };
  const first = open(edit);
  await first.fill('项目说明', '尚未提交');
  await first.press('保存项目设置');
  await first.view.findByText('服务未接受这些内容，请检查后重试。');
  first.view.unmount();
  for (const override of [{ userId: 'bob' }, { origin: 'https://other.test' }, { projectId: 'other' },
    { workspace: { id: 'other-team', slug: 'elsewhere' } }]) {
    const different = open({ ...edit, ...override });
    expect(await different.field('项目说明')).toHaveDisplayValue(base.description);
    different.view.unmount();
  }
  const original = open(edit);
  expect(await original.field('项目说明')).toHaveDisplayValue('尚未提交');
  jest.mocked(api.updateManagedProject).mockResolvedValue({ ...base, description: '尚未提交' });
  await original.press('保存项目设置');
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'saved'));
  expect(jest.mocked(api.updateManagedProject).mock.calls[1][2]).toEqual({ description: '尚未提交' });
});

test('rechecks a stale draft and preserves independent changes before saving a visibility change', async () => {
  const updated = { ...base, description: '同事的新说明' };
  const update = jest.mocked(api.updateManagedProject).mockResolvedValue(updated);
  const { open, props } = scenario();
  const page = open({ projectId: base.id });
  await page.fill('项目名称', '草稿名称');
  await page.press('可见性 · 工作区可见');
  await page.choose('私有项目');
  jest.mocked(api.readProjectSettings).mockResolvedValue(updated);
  page.view.rerender(<ProjectManager {...props} projectId={base.id} invalidation={1} />);
  await page.view.findByText('草稿编辑后，项目设置已更新。');
  expect(page.view.getByLabelText('项目说明')).toHaveDisplayValue(updated.description);
  expect(page.view.getByRole('button', { name: '保存项目设置' })).toBeDisabled();
  await page.press('基于最新设置继续编辑');
  await page.press('保存项目设置');
  expect(update).not.toHaveBeenCalled();
  await page.press('确认变更可见性');
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][1]).toEqual(updated);
  expect(update.mock.calls[0][2]).toMatchObject({ title: '草稿名称', visibility: 'private' });
});

test('archive and restore each require confirmation and return a distinct verified result', async () => {
  const archived = { ...base, archivedAt: '2026-12-03T10:00:00Z' };
  const archive = jest.mocked(api.setProjectArchived).mockResolvedValueOnce(archived).mockResolvedValueOnce(base);
  const { open, props } = scenario();
  const first = open({ projectId: base.id });
  await first.press('归档项目');
  expect(first.view.getByText(/自动化将暂停/)).toBeVisible();
  await first.press('取消');
  expect(archive).not.toHaveBeenCalled();
  await first.press('归档项目');
  await first.press('确认归档');
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'archived'));
  first.view.unmount();
  jest.mocked(api.readProjectSettings).mockResolvedValue(archived);
  const second = open({ projectId: base.id });
  await second.press('恢复项目');
  expect(second.view.queryByLabelText('项目名称')).toBeNull();
  expect(second.view.getByText(/自动化需手动启用/)).toBeVisible();
  await second.press('确认恢复');
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'restored'));
  expect(archive.mock.calls.map(call => call[2])).toEqual([true, false]);
});

test('private participants can edit ordinary fields, access controls stay locked, and revoked roles hide drafts', async () => {
  const limited = { ...base, visibility: 'private', canManageAccess: false };
  jest.mocked(api.readProjectSettings).mockResolvedValue(limited);
  const { open, props } = scenario();
  const page = open({ projectId: base.id });
  await page.fill('项目说明', '个人工作草稿');
  expect(page.view.getByRole('button', { name: '可见性 · 私有项目' })).toBeDisabled();
  expect(page.view.getByRole('button', { name: '项目负责人 · 未指定' })).toBeDisabled();
  expect(page.view.getByRole('button', { name: '保存项目设置' })).toBeEnabled();
  jest.mocked(api.readProjectSettings).mockResolvedValue({ ...limited, canEdit: false });
  page.view.rerender(<ProjectManager {...props} projectId={base.id} invalidation={1} />);
  await page.view.findByText('当前账号没有修改项目的权限。');
  expect(page.view.queryByLabelText('项目说明')).toBeNull();
  expect(page.view.queryByRole('button', { name: '归档项目' })).toBeNull();
});

test('an unconfirmed creation survives reopening and reconciles the selected matching project without submitting again', async () => {
  const create = jest.mocked(api.createManagedProject).mockImplementation(async () => {
    jest.mocked(api.readProjectCreation).mockResolvedValue(true);
    throw new api.ProjectWriteUncertain();
  });
  jest.mocked(api.recoverProjectCreation).mockRejectedValue(new api.ProjectWriteUncertain());
  jest.mocked(api.listProjectCreationCandidates).mockResolvedValue([base, { ...base, id: 'other-project' }]);
  jest.mocked(api.confirmProjectCreation).mockResolvedValue(base);
  const { open, props } = scenario();
  const first = open();
  await first.fill('项目名称', base.title);
  await first.press('创建项目');
  await first.view.findByRole('button', { name: '核对创建结果' });
  first.view.unmount();
  const retry = open();
  await retry.press('核对创建结果');
  expect(retry.view.queryByRole('button', { name: '创建项目' })).toBeNull();
  await retry.press(base.title + ' · ' + base.id);
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'created'));
  expect(create).toHaveBeenCalledTimes(1);
});

test('lost update responses can be reconciled by reading the applied settings without resubmitting', async () => {
  const update = jest.mocked(api.updateManagedProject).mockImplementation(async () => {
    jest.mocked(api.readProjectSettings).mockResolvedValue({ ...base, description: '已保存的说明', updatedAt: 'new' });
    throw new api.ProjectWriteUncertain();
  });
  const { open, props } = scenario();
  const page = open({ projectId: base.id });
  await page.fill('项目说明', '已保存的说明');
  await page.press('保存项目设置');
  await page.press('核对服务端结果');
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'saved'));
  expect(update).toHaveBeenCalledTimes(1);
});

test('explains the private project entitlement and preserves the form for workspace-visible creation', async () => {
  const create = jest.mocked(api.createManagedProject)
    .mockRejectedValueOnce(new AuthError('request', { status: 402, body: { code: 'feature_unavailable' } }))
    .mockResolvedValueOnce(base);
  const { open, props } = scenario();
  const page = open();
  await page.fill('项目名称', '团队协作');
  await page.press('可见性 · 工作区可见');
  await page.choose('私有项目');
  await page.press('创建项目');
  await page.view.findByText(/当前工作区未开通私有项目/);
  expect(page.view.getByLabelText('项目名称')).toHaveDisplayValue('团队协作');
  await page.press('可见性 · 私有项目');
  await page.choose('工作区可见');
  await page.press('创建项目');
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(base.id, 'created'));
  expect(create.mock.calls.map(call => call[1].visibility)).toEqual(['private', 'workspace']);
});

test('cancelling draft discard keeps every field, explicit discard restores the service values without a write', async () => {
  const { open } = scenario();
  const page = open({ projectId: base.id });
  await page.fill('项目说明', '保留到下次的内容');
  await page.press('放弃本机草稿');
  await page.press('取消');
  expect(page.view.getByLabelText('项目说明')).toHaveDisplayValue('保留到下次的内容');
  await page.press('放弃本机草稿');
  await page.press('确认放弃草稿');
  await waitFor(() => expect(page.view.getByLabelText('项目说明')).toHaveDisplayValue(base.description));
  expect(api.updateManagedProject).not.toHaveBeenCalled();
});
