import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { IssueDeliverablesPanel } from '../src/IssueDeliverablesPanel';
import { IssuePropertiesPanel } from '../src/IssuePropertiesPanel';
import * as files from '../src/issueDeliverables';
import * as props from '../src/issueProperties';
import { blankDefinition } from '../src/workflowSettingsApi';
import type { WorkspaceConnection } from '../src/workspaces';
const scope = {
  workspace: { id: 'ws', slug: 'team', name: '团队' },
  userId: 'alice',
  issueId: 'issue',
  projectId: 'project',
  connection: {} as WorkspaceConnection,
};
const origin = 'https://qa.example';
const background = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = background;
  jest.restoreAllMocks();
});
test('version selection keeps latest distinct and jumps to the authenticated source comment', async () => {
  const v1 = {
    id: 'first',
    comment: 'first-comment',
    mime: 'text/plain',
    name: '报告.txt',
    size: 3,
    actor: 'alice',
    actorType: 'member',
    actorName: '甲',
    created: '2026-01-01T00:00:00Z',
  };
  const v2 = { ...v1, id: 'second', comment: 'second-comment', created: '2026-02-01T00:00:00Z' };
  const group = { key: 'text/plain\0报告.txt', latest: v2, versions: [v1, v2] };
  jest.spyOn(files, 'readDeliverables').mockResolvedValue([group]);
  const verify = jest.spyOn(files, 'verifyDeliverable').mockResolvedValue(v1);
  const locate = jest.fn();
  const view = render(
    <IssueDeliverablesPanel scope={scope} invalidation={0} origin={origin} identifier="T-4" locate={locate} />
  );
  fireEvent.press(view.getByText('交付文件'));
  fireEvent.press(await view.findByText('历史版本'));
  fireEvent.press(view.getByText(/^第 1 版 · /));
  fireEvent.press(view.getByText('查看来源评论'));
  await waitFor(() => expect(locate).toHaveBeenCalledWith('first-comment'));
  expect(verify).toHaveBeenCalledWith(scope, group.key, v1);
});
test('restores a multiline draft from the same issue and requires a separate confirmation to clear', async () => {
  const storage = new Map<string, string>();
  const draft = {
    origin,
    storageFor: (key: string) => ({
      read: async () => storage.get(key) ?? null,
      write: async (v: string) => {
        storage.set(key, v);
      },
      remove: async () => {
        storage.delete(key);
      },
    }),
  };
  const row = {
    def: {
      ...blankDefinition(),
      id: 'p',
      name: '结论',
      type: 'text',
      archived: false,
      system: false,
      owner: '',
      projects: [],
      used: 0,
      updated: '',
    },
    value: '原值',
  };
  jest.spyOn(props, 'readIssueProperties').mockResolvedValue({ properties: [row], role: 'member', actors: [] });
  const save = jest.spyOn(props, 'saveProperty').mockResolvedValue(undefined);
  const view = render(
    <IssuePropertiesPanel scope={scope} storage={draft} invalidation={0} invalidate={() => {}} />
  );
  fireEvent.press(view.getByText('自定义属性'));
  fireEvent.press(await view.findByText('编辑结论'));
  await waitFor(() => expect(view.getByLabelText('结论').props.editable).toBe(true));
  fireEvent.changeText(view.getByLabelText('结论'), '草稿\n第二段');
  fireEvent.press(view.getByText('收起编辑'));
  fireEvent.press(view.getByText('编辑结论'));
  await waitFor(() => expect(view.getByLabelText('结论').props.value).toBe('草稿\n第二段'));
  fireEvent.press(view.getByText('清除此值'));
  expect(save).not.toHaveBeenCalled();
  fireEvent.press(view.getByText('确认清除此值'));
  await waitFor(() => expect(save).toHaveBeenCalledWith(scope, row, null, expect.any(Function)));
});
