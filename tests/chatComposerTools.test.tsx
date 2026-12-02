import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { BackHandler, Keyboard, TextInput } from 'react-native';
import { ChatComposerBar } from '../src/ChatComposerBar';
import { ChatMessageBody } from '../src/ChatMessageBody';
import { NavigationShell } from '../src/NavigationShell';
import { ReadingBody } from '../src/ReadingBody';

test('tools open without picking or sending. Back, input focus, and read-only access close them', () => {
  const keyboard = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  const back = jest.spyOn(BackHandler, 'addEventListener');
  const choose = jest.fn(async () => {});
  const send = jest.fn();
  const draw = (disabled: boolean, canAttach = true) => (
    <ChatComposerBar canAttach={canAttach} disabled={disabled} attachmentLabel="选择聊天附件" choose={choose}
      sendLabel="发送消息" sendDisabled={disabled} busy={false} onSend={send}>
      {close => <TextInput accessibilityLabel="草稿" value="待发送" onFocus={close} />}
    </ChatComposerBar>
  );
  try {
    const view = render(draw(false));
    const expand = () => fireEvent.press(view.getByRole('button', { name: '展开聊天工具', expanded: false }));
    expect(view.queryByLabelText('选择聊天附件')).toBeNull();
    expand();
    expect(keyboard).toHaveBeenCalledTimes(1);
    expect(view.getByRole('button', { name: '收起聊天工具', expanded: true })).toBeTruthy();
    expect(view.getByLabelText('选择聊天附件')).toBeTruthy();
    expect(choose).not.toHaveBeenCalled();
    act(() => { expect(back.mock.calls.at(-1)?.[1]({ type: 'hardwareBackPress', timeStamp: 0 })).toBe(true); });
    expect(view.queryByLabelText('选择聊天附件')).toBeNull();
    expand();
    fireEvent(view.getByLabelText('草稿'), 'focus');
    expect(view.queryByLabelText('选择聊天附件')).toBeNull();
    expand();
    view.rerender(draw(true));
    expect(view.queryByLabelText('选择聊天附件')).toBeNull();
    expect(view.getByRole('button', { name: '展开聊天工具' })).toBeDisabled();
    view.rerender(draw(false, false));
    expect(view.queryByLabelText('展开聊天工具')).toBeNull();
    expect(view.getByLabelText('草稿').props.value).toBe('待发送');
    expect(send).not.toHaveBeenCalled();
  } finally {
    keyboard.mockRestore();
    back.mockRestore();
  }
});

test('long chat messages retain selectable Markdown, headings, and expansion with chat-specific text sizes', () => {
  const paragraph = '这是一段完整的聊天正文。'.repeat(75);
  const view = render(<ChatMessageBody item="chat:one" label="聊天消息" source={'## 会议记录\n\n' + paragraph} />);
  fireEvent.press(view.getByRole('button', { name: '展开全文 · 聊天消息' }));
  expect(view.getByRole('header', { name: '会议记录' })).toHaveStyle({ fontSize: 18, lineHeight: 26 });
  expect(view.getByText(paragraph)).toHaveStyle({ fontSize: 15, lineHeight: 24 });
  expect(view.getByText(paragraph).props.selectable).toBe(true);
  const issue = render(<ReadingBody source="议题正文" />);
  expect(issue.getByText('议题正文')).toHaveStyle({ fontSize: 16, lineHeight: 26 });
});

test('a shell refresh while chat tools are open preserves Android Back priority and the latest navigation destination', () => {
  type Handler = Parameters<typeof BackHandler.addEventListener>[1];
  const handlers = new Set<Handler>();
  const events = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_name, fn) => {
    handlers.add(fn);
    return { remove: () => { handlers.delete(fn); } };
  });
  const previous = jest.fn(() => true);
  const refreshed = jest.fn(() => true);
  const pressBack = () => act(() => {
    expect(Array.from(handlers).reverse().some(fn => fn({ type: 'hardwareBackPress', timeStamp: 0 }))).toBe(true);
  });
  const shell = (onBack: () => boolean) => (
    <NavigationShell navigation={{ accountOpen: false, pickerOpen: false, hasWorkspace: true,
      onAccount: jest.fn(), layout: { canDock: false, docked: false, toggle: jest.fn() } }}
      title="会话" tab="chat" onBack={onBack}>
      <ChatComposerBar canAttach disabled={false} attachmentLabel="选择聊天附件" choose={async () => {}}
        sendLabel="发送消息" sendDisabled={false} busy={false} onSend={() => {}}>
        {close => <TextInput accessibilityLabel="草稿" value="保留这段文字" onFocus={close} />}
      </ChatComposerBar>
    </NavigationShell>
  );
  try {
    const view = render(shell(previous));
    fireEvent.press(view.getByRole('button', { name: '展开聊天工具' }));
    view.rerender(shell(refreshed));
    expect(view.getByLabelText('选择聊天附件')).toBeTruthy();
    pressBack();
    expect(refreshed).not.toHaveBeenCalled();
    expect(view.queryByLabelText('选择聊天附件')).toBeNull();
    expect(view.getByLabelText('草稿').props.value).toBe('保留这段文字');
    pressBack();
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(previous).not.toHaveBeenCalled();
    view.unmount();
    expect(handlers.size).toBe(0);
  } finally {
    events.mockRestore();
  }
});
