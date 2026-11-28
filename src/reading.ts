import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

const options = { html: false, linkify: false, maxNesting: 24 };
const markdown = new MarkdownIt(options);

export type ReadingNode = { token: Token; children: ReadingNode[] };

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

export function readMarkdown(source: string) {
  return tree(markdown.parse(source, {}));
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

