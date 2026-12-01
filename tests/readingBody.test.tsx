import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { FocusIssueContentContext } from '../src/IssueDetailScroll';
import { restoreScreenReaderFocus } from '../src/sidebarFocus';
import { ReadingBody, ReadingChoices } from '../src/ReadingBody';
import { logPreview, markdownSummary, previewBlocks, readMarkdown } from '../src/reading';

jest.mock('../src/sidebarFocus', () => ({ restoreScreenReaderFocus: jest.fn() }));

beforeEach(() => { jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false); });
afterEach(() => { jest.restoreAllMocks(); });

const passage = Array.from({ length: 9 }, (_, i) => '第 ' + (i + 1) + ' 段').join('\n\n');

test('each disclosure keeps its own choice on a return visit, and a notification opens its target', () => {
  const choices = new Set<string>();
  const view = (target = false) => <ReadingChoices.Provider value={choices}>
    <ReadingBody item="first" label="评论" source={passage} />
    <ReadingBody item="second" label="回复" target={target} source={passage} />
  </ReadingChoices.Provider>;
  const app = render(view());
  expect(app.queryByText('第 9 段')).toBeNull();
  fireEvent.press(app.getByRole('button', { name: '展开全文 · 评论', expanded: false }));
  expect(app.getAllByText('第 9 段')).toHaveLength(1);
  app.unmount();
  const returned = render(view(true));
  expect(returned.getAllByText('第 9 段')).toHaveLength(2);
  fireEvent.press(returned.getByRole('button', { name: '收起 · 评论', expanded: true }));
  expect(returned.getAllByText('第 9 段')).toHaveLength(1);
});

test.each([
  ['top-level rule', '---\n\n首个可读段落\n\n' + passage, '首个可读段落', '首个可读段落'],
  ['rule in a quote', '> ---\n>\n> 首个可读段落\n\n' + passage, '首个可读段落', '首个可读段落'],
  ['only rules in the collapsed preview', '---\n\n---\n\n---\n\n首个可读段落\n\n' + passage, '首个可读段落', undefined],
  ['only rules', Array(9).fill('---').join('\n\n'), undefined, undefined],
])('restores disclosure focus for %s', async (_name, source, expandedText, collapsedText) => {
  jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockResolvedValue(true);
  const restore = jest.mocked(restoreScreenReaderFocus);
  restore.mockClear();
  const app = render(<FocusIssueContentContext.Provider value={() => true}>
    <ReadingBody item="disclosure" label="回复" source={source} />
  </FocusIssueContentContext.Provider>);
  const focused = (text: string | undefined, buttonLabel: string) => expect.objectContaining({
    props: expect.objectContaining(text ? { children: [[text]] } : { accessibilityLabel: buttonLabel }),
  });

  fireEvent.press(app.getByRole('button', { name: '展开全文 · 回复', expanded: false }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(1));
  expect(restore).toHaveBeenLastCalledWith(focused(expandedText, '收起 · 回复'));

  fireEvent.press(app.getByRole('button', { name: '收起 · 回复', expanded: true }));
  await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
  expect(restore).toHaveBeenLastCalledWith(focused(collapsedText, '展开全文 · 回复'));
});

test.each([
  ['![](diagram.png)', 'diagram.png'],
  ['[](https://example.test/path)', '(https://example.test/path)'],
])('restores disclosure focus to the visible address in %s', async (inlineSource, visibleText) => {
  jest.mocked(AccessibilityInfo.isScreenReaderEnabled).mockResolvedValue(true);
  const restore = jest.mocked(restoreScreenReaderFocus);
  restore.mockClear();
  const source = [inlineSource, ...Array(8).fill('---')].join('\n\n');
  const app = render(<FocusIssueContentContext.Provider value={() => true}>
    <ReadingBody item="address" label="回复" source={source} />
  </FocusIssueContentContext.Provider>);

  for (const [index, action] of ['展开全文 · 回复', '收起 · 回复'].entries()) {
    fireEvent.press(app.getByRole('button', { name: action }));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(index + 1));
    expect(app.getByText(visibleText)).toBeTruthy();
    expect(restore).toHaveBeenLastCalledWith(expect.objectContaining({
      props: expect.objectContaining({ selectable: true }),
    }));
  }
  expect(markdownSummary(readMarkdown(source), 80)).toBe('');
});

test('short Markdown, mixed text and an unfinished fence are readable without disclosure', () => {
  const app = render(<ReadingBody item="a" source={'## 标题\n\n**加粗**与 *Android*\n\n```\n  raw **text**'} />);
  expect(app.getByRole('header', { name: '标题' })).toBeTruthy();
  expect(app.getByText('加粗与 Android')).toBeTruthy();
  expect(app.getByText('  raw **text**', { normalizer: (s) => s })).toBeTruthy();
  expect(app.queryByRole('button')).toBeNull();
});

test('Markdown excerpts keep whitespace, literal code and whole Unicode code points', () => {
  const source = '> 第一行\n> 第二行\n\n- ~~旧版~~ &amp; `a_b`\n- [下一项](https://example.test)\n\n---';
  expect(markdownSummary(readMarkdown(source), 80)).toBe('第一行 第二行 旧版 & a_b 下一项');
  expect(markdownSummary(readMarkdown('**A𠮷B**'), 2)).toBe('A𠮷…');
  expect(markdownSummary(readMarkdown('---\n\n![](diagram.png)'), 80)).toBe('');
});

test('oversized first blocks are disclosed intact and short lists and tables stay whole', () => {
  for (const source of ['中'.repeat(900), '> ' + '内容'.repeat(350), '```\n' + 'x\n'.repeat(18) + '```']) {
    expect(previewBlocks(readMarkdown(source), source)).toBe(0);
  }
  const source = '段落\n\n- one\n- two\n\n| A | B |\n|---|---|\n| a | b |';
  const blocks = readMarkdown(source);
  expect(blocks.map((b) => b.token.type)).toEqual(['paragraph_open', 'bullet_list_open', 'table_open']);
  expect(previewBlocks(blocks, source)).toBe(3);
});

test('log previews end on a complete line and the expanded text retains literal characters and indentation', () => {
  const line = '  **日志**\t42\r\n';
  const value = line.repeat(1000) + '  最后一行';
  expect(logPreview(value)).toBe(line.repeat(5));
  const app = render(<ReadingBody log item="log" label="日志" source={value} />);
  fireEvent.press(app.getByRole('button', { name: '展开全文 · 日志' }));
  expect(app.getByText(value, { normalizer: (s) => s }).props.selectable).toBe(true);
});

test('an oversized opening paragraph shows a readable excerpt and expands to the complete original', () => {
  const opening = '先核对设备，再确认议题。'.repeat(65);
  const view = render(<ReadingBody item="description:issue" source={opening} label="议题正文" />);
  expect(view.getByText(opening.slice(0, 120) + '…')).toBeTruthy();
  fireEvent.press(view.getByRole('button', { name: '展开全文 · 议题正文' }));
  expect(view.getByText(opening).props.selectable).toBe(true);
});

test.each([
  ['| A | B |\n| --- | --- |\n| first | second | EXTRA_CELL |', 'EXTRA_CELL'],
  ['> '.repeat(24) + 'DEEP_QUOTE', 'DEEP_QUOTE'],
])('expands a lossy Markdown block as selectable source', (block, marker) => {
  const intro = Array.from({ length: 7 }, (_, i) => '段落 ' + i).join('\n\n');
  const view = render(<ReadingBody item="a" label="评论" source={intro + '\n\n' + block + '\n\n正文末段'} />);
  expect(view.queryByText(marker, { exact: false })).toBeNull();
  fireEvent.press(view.getByRole('button', { name: '展开全文 · 评论', expanded: false }));
  expect(view.getByText(block, { normalizer: (s) => s }).props.selectable).toBe(true);
  expect(view.getByText('正文末段')).toBeTruthy();
});
