import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { createRef, useContext, useLayoutEffect } from 'react';
import { Platform, View, type HostInstance, type ScrollViewProps } from 'react-native';
import { IssueDetailScroll, ReadingRow, RunOutputParagraphContext } from '../src/IssueDetailScroll';

const rect = (top: number, height: number) => ({ top, bottom: top + height, height });
const mockScroll = { scrollTop: 0, scrollHeight: 0, getBoundingClientRect: () => rect(100, 600) };
const mockScrollTo = jest.fn();
const mockScrollToEnd = jest.fn();
const paragraph = { getBoundingClientRect: () => rect(300, 300) };

jest.mock('react-native/Libraries/Components/ScrollView/ScrollView', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: React.forwardRef(function TestScrollView(props: ScrollViewProps, ref) {
      React.useImperativeHandle(ref, () => ({
        getNativeScrollRef: () => mockScroll,
        scrollTo: mockScrollTo,
        scrollToEnd: mockScrollToEnd,
      }));
      return <View {...props} />;
    }),
  };
});

function RunOutput() {
  const register = useContext(RunOutputParagraphContext);
  useLayoutEffect(() => {
    register(7, paragraph as HostInstance);
    return () => register(7, null);
  }, [register]);
  return null;
}

function detail(fontScale: number, runId = 'run-1') {
  return (
    <IssueDetailScroll issueId="issue-1" runId={runId} fontScale={fontScale}>
      <RunOutput />
    </IssueDetailScroll>
  );
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'android');
  mockScroll.scrollHeight = 1800;
  mockScroll.scrollTop = 800;
  paragraph.getBoundingClientRect = () => rect(300, 300);
  mockScrollTo.mockClear();
  mockScrollToEnd.mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function relayout(app: ReturnType<typeof render>) {
  fireEvent(app.getByTestId('issue-detail-pane'), 'contentSizeChange', 400, mockScroll.scrollHeight);
  act(() => { jest.runOnlyPendingTimers(); });
}

test('restores the same part of the visible output paragraph after font reflow', () => {
  const app = render(detail(1));
  app.rerender(detail(2));
  expect(mockScrollTo).not.toHaveBeenCalled();
  mockScroll.scrollHeight = 3100;
  paragraph.getBoundingClientRect = () => rect(600, 600);
  relayout(app);
  expect(mockScrollTo).toHaveBeenCalledWith({ y: 1200, animated: false });
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

test('keeps the end of a run pinned across repeated font changes', () => {
  mockScroll.scrollTop = 1200;
  const app = render(detail(1));
  app.rerender(detail(2));
  mockScroll.scrollHeight = 3100;
  relayout(app);
  expect(mockScrollToEnd).toHaveBeenCalledTimes(1);

  mockScroll.scrollTop = 2500;
  app.rerender(detail(1));
  mockScroll.scrollHeight = 1800;
  relayout(app);
  expect(mockScrollToEnd).toHaveBeenCalledTimes(2);
});

test('retains a paragraph anchor if a short layout temporarily clamps it to the end', () => {
  const app = render(detail(2));
  app.rerender(detail(1));
  mockScroll.scrollTop = 300;
  mockScroll.scrollHeight = 900;
  paragraph.getBoundingClientRect = () => rect(650, 150);
  relayout(app);
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 300, animated: false });

  app.rerender(detail(2));
  mockScroll.scrollHeight = 1800;
  paragraph.getBoundingClientRect = () => rect(800, 300);
  relayout(app);
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 800, animated: false });
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

test('cancels a scheduled restore when the reader drags or changes run', () => {
  const app = render(detail(1));
  app.rerender(detail(2));
  fireEvent(app.getByTestId('issue-detail-pane'), 'scrollBeginDrag');
  relayout(app);
  fireEvent(app.getByTestId('issue-detail-pane'), 'scrollEndDrag');
  app.rerender(detail(1));
  app.rerender(detail(1, 'run-2'));
  relayout(app);
  expect(mockScrollTo).not.toHaveBeenCalled();
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});

test('returning from a run retries the issue position as the history layout grows', () => {
  const issue = <IssueDetailScroll issueId="issue-1" runId="" fontScale={1} returnPlace={{ y: 850 }}>
    <RunOutput />
  </IssueDetailScroll>;
  const app = render(detail(1));
  mockScroll.scrollHeight = 650;
  app.rerender(issue);
  mockScroll.scrollHeight = 2200;
  relayout(app);
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 850, animated: false });
  mockScrollTo.mockClear();
  relayout(app);
  expect(mockScrollTo).not.toHaveBeenCalled();
});

test('a restored chat row stays at the same viewport fraction when the composer finishes loading', () => {
  const viewport = jest.spyOn(mockScroll, 'getBoundingClientRect');
  const app = render(
    <IssueDetailScroll issueId="chat" runId="" fontScale={1} onNearEndChange={() => {}}
      returnPlace={{ y: 800, row: { id: 'message', fraction: 0.5, viewportFraction: 0.5 } }}>
      <ReadingRow id="message" testID="chat-row" />
    </IssueDetailScroll>,
  );
  // The RN Jest View exposes no native row geometry.
  const row = app.UNSAFE_getByType(ReadingRow).findByType(View).instance;
  row.getBoundingClientRect = () => rect(350, 100);
  act(() => { jest.runOnlyPendingTimers(); });
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 800, animated: false });
  viewport.mockReturnValue(rect(100, 552));
  fireEvent(app.getByTestId('issue-detail-pane'), 'layout');
  expect(mockScrollTo).toHaveBeenLastCalledWith({ y: 824, animated: false });
});

test('a non-drag scroll away from the latest message cancels a pending scroll to the end', () => {
  const scroll = createRef<IssueDetailScroll>();
  const onNearEndChange = jest.fn();
  const app = render(<IssueDetailScroll ref={scroll}
    issueId="chat" runId="" fontScale={1} onNearEndChange={onNearEndChange}
    lastMessageId="last">{null}</IssueDetailScroll>);
  const pane = app.getByTestId('issue-detail-pane');
  const nativeScroll = (y: number) => fireEvent.scroll(pane, {
    nativeEvent: { contentOffset: { x: 0, y },
      contentSize: { width: 360, height: 1800 }, layoutMeasurement: { width: 360, height: 600 } },
  });

  scroll.current!.scrollToEnd();
  nativeScroll(1200);
  expect(onNearEndChange).toHaveBeenLastCalledWith(true);
  nativeScroll(360);
  expect(onNearEndChange).toHaveBeenLastCalledWith(false);
  mockScrollToEnd.mockClear();

  mockScroll.scrollHeight = 1850;
  relayout(app);
  expect(mockScrollToEnd).not.toHaveBeenCalled();
});
