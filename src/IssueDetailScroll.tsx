import { Component, createContext, createRef, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, ScrollView, type HostInstance, type ScrollViewProps } from 'react-native';

export const RunOutputParagraphContext = createContext<(seq: number, node: HostInstance | null) => void>(() => {});
export const FocusIssueContentContext = createContext<(node: HostInstance) => boolean>(() => false);

type DetailProps = Pick<ScrollViewProps, 'style' | 'contentContainerStyle'> & {
  children: ReactNode;
  issueId: string;
  runId: string;
  fontScale: number;
  returnOffset?: number;
};

type ParagraphAnchor = {
  kind: 'paragraph';
  seq: number;
  textFraction: number;
  viewportFraction: number;
};
type ReadingAnchor = { kind: 'end' } | ParagraphAnchor;

export class IssueDetailScroll extends Component<DetailProps, unknown, ReadingAnchor | null> {
  private readonly scroll = createRef<ScrollView>();
  private readonly paragraphs = new Map<number, HostInstance>();
  private pending: ReadingAnchor | null = null;
  private clamped: { anchor: ParagraphAnchor; y: number } | null = null;
  private frame: number | null = null;
  private dragging = false;
  private issueOffset = this.props.returnOffset ?? 0;

  private setParagraph = (seq: number, node: HostInstance | null) => {
    if (node) this.paragraphs.set(seq, node);
    else this.paragraphs.delete(seq);
  };

  private sameRun(previous: DetailProps) {
    return previous.issueId === this.props.issueId && previous.runId === this.props.runId;
  }

  getSnapshotBeforeUpdate(previous: DetailProps): ReadingAnchor | null {
    if (Platform.OS !== 'android' || !this.props.runId || !this.sameRun(previous)
      || previous.fontScale === this.props.fontScale || this.dragging || !this.paragraphs.size) return null;
    if (this.pending) return this.pending;

    const scroll = this.scroll.current?.getNativeScrollRef();
    if (!scroll) return null;
    const y = scroll.scrollTop;
    if (this.clamped && Math.abs(this.clamped.y - y) <= 2) return this.clamped.anchor;
    if (y <= 0) return null;
    const viewport = scroll.getBoundingClientRect();
    if (viewport.height <= 0) return null;
    if (scroll.scrollHeight - viewport.height - y <= 2) return { kind: 'end' };

    // Use the output nearest the middle of the viewport as the reading anchor.
    const center = viewport.top + viewport.height / 2;
    let closest = Infinity;
    let anchor: ParagraphAnchor | null = null;
    for (const [seq, node] of this.paragraphs) {
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0 || rect.top >= viewport.bottom || rect.bottom <= viewport.top) continue;
      const point = Math.max(rect.top, Math.min(center, rect.bottom));
      const distance = Math.abs(point - center);
      if (distance >= closest) continue;
      closest = distance;
      anchor = {
        kind: 'paragraph', seq,
        textFraction: (point - rect.top) / rect.height,
        viewportFraction: (point - viewport.top) / viewport.height,
      };
    }
    return anchor;
  }

  componentDidUpdate(previous: DetailProps, _previousState: unknown, snapshot: ReadingAnchor | null) {
    if (previous.issueId !== this.props.issueId) {
      this.issueOffset = this.props.returnOffset ?? 0;
      this.scrollToIssueOffset();
    }
    if (!this.sameRun(previous)) {
      this.clamped = null;
      this.dragging = false;
    } else if (previous.fontScale === this.props.fontScale) return;
    this.cancelRestore();
    if (!snapshot) return;

    this.pending = snapshot;
    // A content layout event normally schedules the restore. Also handle a
    // reflow at the same total height, which does not send that event.
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(this.restore);
    });
  }

  componentWillUnmount() {
    this.cancelRestore();
  }

  private cancelRestore = () => {
    this.pending = null;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  };

  scrollToTop = () => {
    this.clamped = null;
    this.issueOffset = 0;
    this.cancelRestore();
    this.scroll.current?.scrollTo({ y: 0, animated: false });
  };

  private onContentSizeChange = () => {
    if (this.issueOffset) this.scrollToIssueOffset();
    if (!this.pending) return;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(this.restore);
  };

  getOffset = () => this.scroll.current?.getNativeScrollRef()?.scrollTop ?? 0;

  private focusContent = (node: HostInstance) => {
    const scroll = this.scroll.current?.getNativeScrollRef();
    const rect = node.getBoundingClientRect?.();
    if (!scroll?.getBoundingClientRect || !rect?.height) return false;
    const viewport = scroll.getBoundingClientRect();
    if (!viewport.height) return false;
    const target = scroll.scrollTop + rect.top - viewport.top;
    this.issueOffset = 0;
    this.scroll.current?.scrollTo({ y: Math.max(0, target - 16), animated: false });
    AccessibilityInfo.sendAccessibilityEvent?.(node, 'focus');
    return true;
  };

  private scrollToIssueOffset = () => {
    const scroll = this.scroll.current?.getNativeScrollRef();
    if (!scroll) return;
    const max = scroll.scrollHeight - scroll.getBoundingClientRect().height;
    const y = this.issueOffset;
    this.scroll.current?.scrollTo({ y, animated: false });
    if (max >= y) this.issueOffset = 0;
  };

  private restore = () => {
    const anchor = this.pending;
    this.cancelRestore();
    if (!anchor) return;
    this.clamped = null;
    if (anchor.kind === 'end') {
      this.scroll.current?.scrollToEnd({ animated: false });
      return;
    }

    const scroll = this.scroll.current?.getNativeScrollRef();
    const rect = this.paragraphs.get(anchor.seq)?.getBoundingClientRect();
    if (!scroll || !rect || rect.height <= 0) return;
    const viewport = scroll.getBoundingClientRect();
    const withinParagraph = rect.top + anchor.textFraction * rect.height;
    const withinViewport = viewport.top + anchor.viewportFraction * viewport.height;
    const requestedY = scroll.scrollTop + withinParagraph - withinViewport;
    const y = Math.min(Math.max(0, requestedY), Math.max(0, scroll.scrollHeight - viewport.height));
    // A smaller font can clamp an interior anchor to the end. Keep the
    // paragraph for the next reflow unless the reader scrolls again.
    if (Math.abs(requestedY - y) > 2) this.clamped = { anchor, y };
    this.scroll.current?.scrollTo({ y, animated: false });
  };

  private startDragging = () => {
    this.dragging = true;
    this.issueOffset = 0;
    this.clamped = null;
    this.cancelRestore();
  };

  render() {
    return (
      <ScrollView ref={this.scroll} testID="issue-detail-pane" style={this.props.style}
        contentContainerStyle={this.props.contentContainerStyle} keyboardShouldPersistTaps="handled"
        onContentSizeChange={this.onContentSizeChange}
        onScrollBeginDrag={this.startDragging}
        onScrollEndDrag={() => { this.dragging = false; }}>
        <RunOutputParagraphContext.Provider value={this.setParagraph}>
          <FocusIssueContentContext.Provider value={this.focusContent}>{this.props.children}</FocusIssueContentContext.Provider>
        </RunOutputParagraphContext.Provider>
      </ScrollView>
    );
  }
}
