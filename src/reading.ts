import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

const options = { html: false, linkify: false, maxNesting: 24 };
const markdown = new MarkdownIt(options);

export type ReadingNode = { token: Token; children: ReadingNode[]; literal?: string };

function tree(tokens: Token[]) {
  const roots: ReadingNode[] = [];
  const stack = [roots];
  for (const token of tokens) {
    if (token.nesting < 0) {
      stack.pop();
      continue;
    }
    const node = { token, children: token.children ? tree(token.children) : [] as ReadingNode[] };
    stack[stack.length - 1].push(node);
    if (token.nesting > 0) stack.push(node.children);
  }
  return roots;
}

function tableColumns(line: string) {
  // markdown-it treats a pipe immediately following a backslash as cell text.
  const row = line.trim().replace(/^(?:>\s*)+/, '').trim();
  let count = 1;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '|' && row[i - 1] !== '\\') count++;
  }
  if (row.startsWith('|')) count--;
  if (row.endsWith('|') && row[row.length - 2] !== '\\') count--;
  return count;
}

function needsLiteral(node: ReadingNode, lines: string[]): boolean {
  const { token, children } = node;
  if (token.nesting > 0 && token.level + 1 >= options.maxNesting) return true;
  if (token.type === 'table_open') {
    const header = children[0]?.children[0];
    const body = children.find((section) => section.token.type === 'tbody_open');
    if (header && body?.children.some(({ token: row }) =>
      row.map && tableColumns(lines[row.map[0]]) > header.children.length)) return true;
  }
  return children.some((child) => needsLiteral(child, lines));
}

export function readMarkdown(source: string) {
  const blocks = tree(markdown.parse(source, {}));
  const lines = source.split(/\r\n?|\n/);
  for (const block of blocks) {
    const range = block.token.map;
    if (range && needsLiteral(block, lines)) {
      block.literal = lines.slice(range[0], range[1]).join('\n');
    }
  }
  return blocks;
}

function summaryText({ token, children }: ReadingNode): string {
  switch (token.type) {
    case 'softbreak': case 'hardbreak': return ' ';
    case 'text': case 'code_inline': case 'code_block': case 'fence': return token.content;
    case 'inline': case 'image': return children.map(summaryText).join('');
    default: return children.map(summaryText).join(token.block ? ' ' : '');
  }
}

export function markdownSummary(blocks: ReadingNode[], limit: number) {
  const text = blocks.map(summaryText).join(' ').replace(/\s+/gu, ' ').trim();
  const characters = Array.from(text);
  return characters.length > limit ? characters.slice(0, limit).join('').trimEnd() + '…' : text;
}

// Keep complete top-level blocks. An oversized first block gets a disclosure
// of its own, so a table, fenced example or paragraph is never cut in half.
export function previewBlocks(blocks: ReadingNode[], source: string) {
  const lines = source.split(/\r\n?|\n/);
  if (source.length <= 600 && lines.length <= 12 && blocks.length <= 6) return blocks.length;
  let end = 0;
  let size = 0;
  for (const line of lines.slice(0, 7)) {
    size += line.length + 1;
    if (size > 361) break;
    end++;
  }
  return blocks.slice(0, 3).filter(({ token }) => token.map && token.map[1] <= end).length;
}

export function logPreview(source: string) {
  if (source.length <= 600 && source.split('\n', 13).length <= 12) return source;
  let end = 0;
  for (let i = 0; i < 5; i++) {
    const next = source.indexOf('\n', end);
    if (next < 0 || next + 1 > 360) break;
    end = next + 1;
  }
  return source.slice(0, end);
}
