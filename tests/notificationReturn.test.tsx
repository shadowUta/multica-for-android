import { beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import { createRef } from 'react';
import type { ScrollViewProps, ViewProps } from 'react-native';
import { IssueDetailScroll, type ReadingPlace } from '../src/IssueDetailScroll';
import { IssueScreen } from '../src/IssueScreen';
import type { WorkspaceConnection } from '../src/workspaces';

const rect = (top: number, height: number) => ({ top, bottom: top + height, height });
const mockScroll = { scrollTop: 0, scrollHeight: 2700, getBoundingClientRect: () => rect(100, 600) };
const mockScrollTo = jest.fn(({ y }: { y: number }) => {
  mockScroll.scrollTop = Math.min(y, Math.max(0, mockScroll.scrollHeight - 600));
});

jest.mock('react-native/Libraries/Components/View/View', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: React.forwardRef((props: Record<string, unknown>, ref) => React.createElement('View', { ...props, ref })),
  };
});

jest.mock('react-native/Libraries/Components/ScrollView/ScrollView', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: React.forwardRef(function TestScrollView(props: ScrollViewProps, ref) {
      React.useImperativeHandle(ref, () => ({ getNativeScrollRef: () => mockScroll, scrollTo: mockScrollTo }));
      return <View {...props} />;
    }),
  };
});

const workspace = { id: 'workspace-1', slug: 'fixture', name: 'Synthetic workspace' };
const userId = 'member-1';
const timestamp = '2026-11-28T10:00:00.123456Z';
function connection(request: WorkspaceConnection['request']): WorkspaceConnection {
  return {
    request, authenticateSocket: jest.fn(), downloadAttachment: async () => new Uint8Array(),
    downloadAttachmentFile: async () => { throw new Error('Unexpected download'); },
  };
}

beforeEach(() => {
  mockScroll.scrollTop = 0;
  mockScroll.scrollHeight = 2700;
  mockScrollTo.mockClear();
});

test('returning from a run keeps its row after the linked reply arrives; a new notification visit focuses again', async () => {
  const issue = { id: 'issue-1', workspace_id: workspace.id, identifier: 'TEST-1', title: 'Synthetic issue',
    status: 'todo', revision: 1, assignee_id: null, assignee_type: null };
  const reply = { id: 'linked-comment', issue_id: issue.id, content: 'SYNTHETIC_LINKED_COMMENT', created_at: timestamp };
  const run = { id: 'run-1', workspace_id: workspace.id, issue_id: issue.id, status: 'completed' };
  let holdComments = false;
  let release: ((value: typeof reply[]) => void) | undefined;
  const request = jest.fn<WorkspaceConnection['request']>(async (path, method) => {
    expect(method).toBe('GET');
    if (path === '/api/issues/issue-1') return issue;
    if (path.endsWith('/active-task')) return { tasks: [] };
    if (path.endsWith('/task-runs')) return [run];
    if (path.endsWith('/messages')) return [];
    if (path.includes('/comments?thread=linked-comment')) {
      if (holdComments) return new Promise<typeof reply[]>((resolve) => { release = resolve; });
      return [reply];
    }
    throw new Error(path);
  });
  const pane = createRef<IssueDetailScroll>();
  let place: ReadingPlace | undefined;
  const requestRun = jest.fn((id: string, from?: ReadingPlace) => { if (id) place = from; });
  const props = {
    connection: connection(request), workspace, userId, issueId: issue.id, invalidation: 0,
    discussionAnchor: 'linked-comment', onRun: requestRun, getRunPlace: (id: string) => pane.current?.getPlace(id),
    dispatchStorage: { read: async () => null, write: async () => {} },
    storageKey: 'synthetic', devicesFresh: true, setDispatching: jest.fn(), onInvalidate: jest.fn(),
  };
  const screen = (runId: string) => <IssueDetailScroll ref={pane} issueId={issue.id}
    runId={runId} fontScale={1} returnPlace={runId ? undefined : place}>
    <IssueScreen {...props} runId={runId} />
  </IssueDetailScroll>;
  const renderPane = () => render(screen(''), {
    createNodeMock: ({ props }) => ({
      getBoundingClientRect: () => (props as ViewProps).onLayout
        ? rect(100 + 220 - mockScroll.scrollTop, 100)
        : rect(100 + 1450 - mockScroll.scrollTop, 100),
    }),
  });
  const app = renderPane();
  fireEvent(await app.findByText(reply.content), 'layout');
  await waitFor(() => expect(mockScroll.scrollTop).toBe(204));
  mockScroll.scrollTop = 1320;
  await act(async () => { fireEvent.press(app.getByRole('button', { name: '成功 · run-1' })); });
  expect(requestRun).toHaveBeenCalledWith(run.id, expect.objectContaining({ y: 1320,
    row: expect.objectContaining({ id: run.id }) }));
  app.rerender(screen(run.id));
  await app.findByText('暂无运行消息。');
  holdComments = true;
  mockScroll.scrollTop = 0;
  mockScroll.scrollHeight = 1000;
  app.rerender(screen(''));
  await waitFor(() => expect(release).toBeDefined());
  expect(mockScroll.scrollTop).toBe(400);
  mockScroll.scrollHeight = 2700;
  fireEvent(app.getByTestId('issue-detail-pane'), 'contentSizeChange', 400, 2700);
  expect(mockScroll.scrollTop).toBeCloseTo(1320);

  await act(async () => { release?.([reply]); });
  fireEvent(await app.findByText(reply.content), 'layout');
  await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  expect(mockScroll.scrollTop).toBe(1320);
  fireEvent(app.getByTestId('issue-detail-pane'), 'contentSizeChange', 400, 2800);
  expect(mockScroll.scrollTop).toBe(1320);

  app.unmount();
  holdComments = false;
  place = undefined;
  mockScroll.scrollTop = 0;
  const reopened = renderPane();
  fireEvent(await reopened.findByText(reply.content), 'layout');
  await waitFor(() => expect(mockScroll.scrollTop).toBe(204));
});
