import { createContext, useCallback, useContext, useMemo, useRef, useState, type ContextType, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, ScrollView, Text as Span, View, type HostInstance } from 'react-native';
import { Button, Text, ThemeContext } from './controls';
import { FocusIssueContentContext } from './IssueDetailScroll';
import { restoreScreenReaderFocus } from './sidebarFocus';
import { firstReadableNode, inlineAnnotation, logPreview, markdownSummary, previewBlocks, readMarkdown, type ReadingNode } from './reading';

// Owned by the mounted account/workspace. Only expansion choices are retained.
export const ReadingChoices = createContext<Set<string> | undefined>(undefined);

function inline(nodes: ReadingNode[], styles: ContextType<typeof ThemeContext>['styles']): ReactNode[] {
  return nodes.map((node, index) => {
    const { token, children } = node;
    const inside = () => inline(children, styles);
    switch (token.type) {
      case 'softbreak': case 'hardbreak': return '\n';
      case 'strong_open': return <Span key={index} style={{ fontWeight: 'bold' }}>{inside()}</Span>;
      case 'em_open': return <Span key={index} style={{ fontStyle: 'italic' }}>{inside()}</Span>;
      case 's_open': return <Span key={index} style={{ textDecorationLine: 'line-through' }}>{inside()}</Span>;
      case 'code_inline': return <Span key={index} style={styles.inlineCode}>{token.content}</Span>;
      case 'link_open': return <Span key={index} style={styles.readingLink}>{inside()}{inlineAnnotation(node)}</Span>;
      case 'image': return inlineAnnotation(node);
      default: return children.length ? inside() : token.content;
    }
  });
}

function Code({ value, focusRef }: { value: string; focusRef?: Ref<Span> }) {
  const { styles } = useContext(ThemeContext);
  return <ScrollView horizontal nestedScrollEnabled style={styles.codeFrame} contentContainerStyle={styles.codePadding}>
    <Text ref={focusRef} selectable style={styles.codeText}>{value}</Text>
  </ScrollView>;
}

function Block({ node, targetNode, textRef }: { node: ReadingNode; targetNode?: ReadingNode; textRef: Ref<Span> }) {
  const { styles } = useContext(ThemeContext);
  const { token, children } = node;
  const focusRef = node === targetNode ? textRef : undefined;
  if (node.literal !== undefined) return <Text ref={focusRef} selectable style={styles.prose}>{node.literal}</Text>;
  const contents = () => children.map((child, i) => <Block key={i} node={child} targetNode={targetNode} textRef={textRef} />);
  const formatted = () => children.map((child) => inline(child.children, styles));
  switch (token.type) {
    case 'heading_open': {
      const heading = token.tag === 'h1' ? styles.readingH1 : token.tag === 'h2' ? styles.readingH2 : styles.readingH3;
      return <Text ref={focusRef} accessibilityRole="header" selectable style={heading}>{formatted()}</Text>;
    }
    case 'paragraph_open': return <Text ref={focusRef} selectable style={styles.prose}>{formatted()}</Text>;
    case 'blockquote_open': return <View style={styles.quote}>{contents()}</View>;
    case 'ordered_list_open': case 'bullet_list_open': {
      const start = Number(token.attrGet('start') ?? 1);
      return <View style={styles.listItems}>{children.map((item, i) => <View key={i} style={styles.listLine}>
        <Text style={styles.prose}>{token.type === 'bullet_list_open' ? '•' : (start + i) + '.'}</Text>
        <View style={styles.listContent}><Block node={item} targetNode={targetNode} textRef={textRef} /></View>
      </View>)}</View>;
    }
    case 'fence': case 'code_block': return <Code value={token.content.replace(/\n$/, '')} focusRef={focusRef} />;
    case 'hr': return <View style={styles.readingRule} />;
    case 'table_open': return <ScrollView horizontal nestedScrollEnabled style={styles.tableFrame}>
      <View>{children.flatMap((section) => section.children).map((row, i) => <View key={i} style={styles.tableRow}>
        {row.children.map((cell, col) => <View key={col} style={[styles.tableCell, cell.token.tag === 'th' && styles.tableHead]}>
          <Text ref={cell === targetNode ? textRef : undefined} selectable style={[styles.prose, cell.token.tag === 'th' && { fontWeight: 'bold' }]}>
            {cell.children.map((entry) => inline(entry.children, styles))}
          </Text>
        </View>)}
      </View>)}</View>
    </ScrollView>;
    default: return <View style={styles.readingStack}>{contents()}</View>;
  }
}

export function ReadingBody({ source, item, label, log, target, anchorRef, onLayout, renderFooterAction }: {
  source: string; item?: string; label?: string; log?: boolean; target?: boolean;
  anchorRef?: Ref<HostInstance>; onLayout?: () => void; renderFooterAction?: (summary: string) => ReactNode;
}) {
  const { styles } = useContext(ThemeContext);
  const choices = useContext(ReadingChoices);
  const focus = useContext(FocusIssueContentContext);
  const anchor = useRef<View>(null);
  const firstText = useRef<Span>(null);
  const disclosureButton = useRef<View>(null);
  const setAnchor = useCallback((node: View | null) => {
    anchor.current = node;
    if (typeof anchorRef === 'function') anchorRef(node);
    else if (anchorRef) anchorRef.current = node;
  }, [anchorRef]);
  const [expanded, setExpanded] = useState(() => !!target || !!item && !!choices?.has(item));
  const blocks = useMemo(() => log ? [] : readMarkdown(source), [source, log]);
  const count = useMemo(() => item && !log ? previewBlocks(blocks, source) : blocks.length, [blocks, item, log, source]);
  const preview = useMemo(() => log && item ? logPreview(source) : source, [item, log, source]);
  const long = log ? preview !== source : count < blocks.length;
  const title = expanded ? '收起' : '展开全文';
  const hasFooter = !!renderFooterAction;
  const summary = useMemo(() => hasFooter ? markdownSummary(blocks, 80) : '', [blocks, hasFooter]);
  const excerpt = useMemo(() => {
    const first = blocks[0];
    return count === 0 && first?.token.type === 'paragraph_open' && first.literal === undefined
      ? markdownSummary([first], 120) : '';
  }, [blocks, count]);
  const footerAction = renderFooterAction?.(summary);
  const shownBlocks = expanded ? blocks : blocks.slice(0, count);
  const targetNode = item && long ? firstReadableNode(shownBlocks) : undefined;
  return <View ref={setAnchor} onLayout={onLayout} collapsable={false} style={styles.readingStack}>
    {log ? (expanded || preview ? <Code value={expanded ? source : preview} focusRef={firstText} /> : null) :
      shownBlocks.map((node, i) => node.token.type === 'heading_open' && i > 0
        ? <View key={i} style={styles.readingSectionStart}><Block node={node} targetNode={targetNode} textRef={firstText} /></View>
        : <Block key={i} node={node} targetNode={targetNode} textRef={firstText} />)}
    {long && !expanded && (log ? !preview : !count) && (excerpt
      ? <Text ref={firstText} selectable style={styles.prose}>{excerpt}</Text>
      : <Text ref={firstText} style={styles.rowCaption}>{log ? '长日志' : '长内容'} · {source.length} 字符</Text>)}
    {((item && long) || footerAction) && <View style={styles.actions} testID="reading-actions">
      {item && long && <Button ref={disclosureButton} secondary title={title}
        accessibilityLabel={title + ' · ' + label} expanded={expanded} onPress={() => {
          if (expanded) {
            choices?.delete(item);
            if (anchor.current) focus(anchor.current);
          } else choices?.add(item);
          setExpanded(!expanded);
          void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
            if (!enabled) return;
            requestAnimationFrame(() => {
              const node = firstText.current ?? disclosureButton.current;
              if (node && focus(node)) restoreScreenReaderFocus(node);
            });
          });
        }} />}
      {footerAction}
    </View>}
  </View>;
}
