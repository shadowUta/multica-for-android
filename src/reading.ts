import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

const options = { html: false, linkify: false, maxNesting: 24 };
const markdown = new MarkdownIt(options);

export type ReadingNode = { token: Token; children: ReadingNode[]; literal?: string; extraCellText?: string };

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

function tableCells(line: string) {
  // markdown-it treats a pipe immediately following a backslash as cell text.
  const row = line.trim().replace(/^(?:>\s*)+/, '').trim();
  const cells: string[] = [];
  let start = 0;
  for (let i = 0; i < row.length; i++) {
    if (row[i] === '|' && row[i - 1] !== '\\') {
      cells.push(row.slice(start, i));
      start = i + 1;
    }
  }
  cells.push(row.slice(start));
  if (cells[0] === '') cells.shift();
  if (cells.at(-1) === '') cells.pop();
  return cells;
}

function needsLiteral(node: ReadingNode, lines: string[], env: object): boolean {
  const { token, children } = node;
  let lossy = token.nesting > 0 && token.level + 1 >= options.maxNesting;
  if (token.type === 'table_open') {
    const columnCount = children[0]?.children[0]?.children.length;
    const body = children.find((section) => section.token.type === 'tbody_open');
    for (const row of body?.children ?? []) {
      if (!columnCount || !row.token.map) continue;
      const cells = tableCells(lines[row.token.map[0]]);
      if (cells.length <= columnCount) continue;

      // The parser dropped these cells. Use the table's inline syntax and link references.
      row.extraCellText = cells.slice(columnCount).map((cell) => {
        const inline = markdown.parseInline(cell.trim().replace(/\\\|/g, '|'), env);
        return tree(inline).map(summaryText).join('');
      }).join(' ');
      lossy = true;
    }
  }
  for (const child of children) {
    if (needsLiteral(child, lines, env)) lossy = true;
  }
  return lossy;
}

export function readMarkdown(source: string) {
  const env = {};
  const blocks = tree(markdown.parse(source, env));
  const lines = source.split(/\r\n?|\n/);
  for (const block of blocks) {
    const range = block.token.map;
    if (range && needsLiteral(block, lines, env)) {
      block.literal = lines.slice(range[0], range[1]).join('\n');
    }
  }
  return blocks;
}

function summaryText({ token, children, extraCellText }: ReadingNode): string {
  switch (token.type) {
    case 'softbreak': case 'hardbreak': return ' ';
    case 'text': case 'code_inline': case 'code_block': case 'fence': return token.content;
    case 'inline': case 'image': return children.map(summaryText).join('');
    case 'tr_open': return [...children.map(summaryText), extraCellText ?? ''].join(' ');
    default: return children.map(summaryText).join(token.block ? ' ' : '');
  }
}

export function inlineAnnotation({ token, children }: ReadingNode): string {
  if (token.type === 'image') return [token.content, token.attrGet('src')].filter(Boolean).join(' · ');
  if (token.type !== 'link_open') return '';
  const href = token.attrGet('href');
  return href && (children.length !== 1 || children[0].token.content !== href) ? ' (' + href + ')' : '';
}

function hasRenderedText(node: ReadingNode): boolean {
  const { token, children } = node;
  if (token.type === 'softbreak' || token.type === 'hardbreak') return false;
  const annotation = inlineAnnotation(node);
  if (token.type === 'image') return !!annotation.trim();
  if (annotation) return true;
  return children.length ? children.some(hasRenderedText) : !!token.content.trim();
}

// Follow the same order as the text rendered by ReadingBody.
export function firstReadableNode(nodes: ReadingNode[]): ReadingNode | undefined {
  for (const node of nodes) {
    if (node.literal !== undefined) {
      if (node.literal.trim()) return node;
      continue;
    }
    switch (node.token.type) {
      case 'heading_open': case 'paragraph_open': case 'th_open': case 'td_open':
      case 'fence': case 'code_block':
        if (hasRenderedText(node)) return node;
        break;
      default: {
        const child = firstReadableNode(node.children);
        if (child) return child;
      }
    }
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
