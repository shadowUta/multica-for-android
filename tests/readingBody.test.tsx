import { expect, test } from '@jest/globals';
import { fireEvent, render } from '@testing-library/react-native';
import { ReadingBody, ReadingChoices } from '../src/ReadingBody';
import { logPreview, markdownSummary, previewBlocks, readMarkdown } from '../src/reading';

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
