import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AppState } from 'react-native';
import * as board from '../src/board';
import * as moves from '../src/boardMoves';
import { BoardMoveDialog, boardDropSlot } from '../src/BoardMoveDialog';
import type { WorkspaceConnection } from '../src/workspaces';
const old = AppState.currentState;
beforeEach(() => {
  AppState.currentState = 'active';
});
afterEach(() => {
  AppState.currentState = old;
  jest.restoreAllMocks();
});
test('drop hit testing clips offscreen slots, identifies neighboring issues and the end slot', () => {
  const area = { x: 10, y: 80, width: 200, height: 180 };
  const frames = [
    { id: 'first', frame: { x: 10, y: 45, width: 200, height: 75 } },
    { id: 'end', frame: { x: 10, y: 121, width: 200, height: 75 } },
  ];
  expect(boardDropSlot(20, 65, area, frames)).toBeUndefined();
  expect(boardDropSlot(20, 85, area, frames)).toBe('first');
  expect(boardDropSlot(20, 170, area, frames)).toBe('end');
});
test('accessible destination selection shows reviewed handoff and only confirms a move on the final press', async () => {
  const source = {
    id: 'a',
    projectId: 'p',
    title: '复核稿件',
    status: 'todo',
    statusName: '待办',
    identifier: 'T-1',
    revision: 3,
    assigneeId: '',
    assigneeType: '',
    assignmentKnown: true,
  };
  const target = { ...source, id: 'b', identifier: 'T-2', title: '归档', status: 'done' };
  const scope = {
    workspace: { id: 'ws', slug: 'qa', name: '团队' },
    userId: 'alice',
    projectId: 'p',
    connection: {} as WorkspaceConnection,
  };
  const changed = jest.fn();
  jest.spyOn(board, 'readBoardRows').mockResolvedValue({ issues: [target], nextCursor: null });
  const prepare = jest
    .spyOn(moves, 'planBoardMove')
    .mockResolvedValue({
      source,
      status: 'done',
      dropBefore: 'b',
      anchors: { before_id: null, after_id: 'b' },
      handoff: { handler: { id: '编辑', type: 'member' }, previousRuns: 0 },
    });
  const commit = jest.spyOn(moves, 'commitBoardMove').mockResolvedValue({ ...source, status: 'done' });
  const app = render(
    <BoardMoveDialog
      scope={scope}
      source={source}
      groups={[
        { key: 'status:todo', status: 'todo', name: '待办' },
        { key: 'status:done', status: 'done', name: '已完成' },
      ]}
      invalidation={0}
      close={jest.fn()}
      changed={changed}
    />
  );
  fireEvent.press(app.getByRole('button', { name: '目标状态 · 待办' }));
  fireEvent.press(app.getByRole('button', { name: '已完成' }));
  fireEvent.press(await app.findByRole('button', { name: '移到 T-2 · 归档 之前' }));
  await app.findByText('工作流将交接给 编辑');
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(commit).not.toHaveBeenCalled();
  const confirm = app.getByRole('button', { name: '确认移动议题' });
  await waitFor(() => expect(confirm).toBeEnabled());
  fireEvent.press(confirm);
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
});
