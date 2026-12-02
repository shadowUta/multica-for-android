import { expect, jest, test } from '@jest/globals';
import { act, fireEvent, render } from '@testing-library/react-native';
import { BackHandler, Keyboard, TextInput } from 'react-native';
import { ChatComposerBar } from '../src/ChatComposerBar';
import { ChatMessageBody } from '../src/ChatMessageBody';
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
