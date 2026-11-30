import { Component, createContext, createRef, useCallback, useContext, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, ScrollView, View, type ViewProps, type HostInstance, type ScrollViewProps } from 'react-native';

export const RunOutputParagraphContext = createContext<(seq: number, node: HostInstance | null) => void>(() => {});
export const FocusIssueContentContext = createContext<(node: HostInstance) => boolean>(() => false);

type RowAnchor = { id: string; fraction: number; viewportFraction: number };
export type ReadingPlace = { y: number; row?: RowAnchor };
const ReadingRowContext = createContext<(id: string, node: HostInstance | null) => void>(() => {});

export function ReadingRow({ id, ...props }: ViewProps & { id: string }) {
  const register = useContext(ReadingRowContext);
  const ref = useCallback((node: View | null) => register(id, node), [register, id]);
  return <View {...props} ref={ref} collapsable={false} />;
}

type DetailProps = Pick<ScrollViewProps, 'style' | 'contentContainerStyle'> & {
  children: ReactNode;
  issueId: string;
  runId: string;
  fontScale: number;
  returnOffset?: number;
  returnPlace?: ReadingPlace;
  onLeave?: (place: ReadingPlace) => void;
  startAtEnd?: boolean;
  lastMessageId?: string;
  onNearEndChange?: (near: boolean) => void;
  onOffsetChange?: (y: number) => void;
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
  private nearEnd = this.props.startAtEnd ?? false;
  private pendingEnd = this.nearEnd;
  private issueOffset = this.props.returnPlace?.y ?? this.props.returnOffset ?? 0;
  private returnRow = this.props.returnPlace?.row;
  private readonly rows = new Map<string, HostInstance>();
  private rowFrame: number | null = null;
  private setRow = (id: string, node: HostInstance | null) => {
    if (node) this.rows.set(id, node);
    else this.rows.delete(id);
    if (node && this.returnRow?.id === id) {
      if (this.rowFrame !== null) cancelAnimationFrame(this.rowFrame);
      this.rowFrame = requestAnimationFrame(() => {
        this.rowFrame = null;
        if (this.returnRow?.id === id) this.scrollToIssueOffset();
      });
    }
  };

  getPlace = (preferred?: string): ReadingPlace => {
    const scroll = this.scroll.current?.getNativeScrollRef();
    const y = scroll?.scrollTop ?? 0;
    const viewport = scroll?.getBoundingClientRect?.();
    if (!y || !viewport?.height) return { y };
    const middle = viewport.top + viewport.height / 2;
    let closest = Infinity;
    let row: RowAnchor | undefined;
    for (const [id, node] of this.rows) {
      if (preferred && preferred !== id) continue;
      const rect = node.getBoundingClientRect?.();
      if (!rect?.height || rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue;
      const point = Math.max(rect.top, Math.min(middle, rect.bottom));
      const distance = Math.abs(point - middle);
      if (distance >= closest) continue;
      closest = distance;
      row = { id, fraction: (point - rect.top) / rect.height, viewportFraction: (point - viewport.top) / viewport.height };
    }
    return { y, row };
  };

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
    if (this.nearEnd && this.props.lastMessageId && this.props.lastMessageId !== previous.lastMessageId) {
      this.scrollToEnd();
    }
    if (previous.issueId !== this.props.issueId || (previous.runId && !this.props.runId)) {
      this.issueOffset = this.props.returnPlace?.y ?? this.props.returnOffset ?? 0;
      this.returnRow = this.props.returnPlace?.row;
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
    if (this.props.onLeave && this.scroll.current?.getNativeScrollRef()) this.props.onLeave(this.getPlace());
    if (this.rowFrame !== null) cancelAnimationFrame(this.rowFrame);
    this.cancelRestore();
  }

  private cancelRestore = () => {
    this.pending = null;
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  };

  scrollToTop = () => {
    this.returnRow = undefined;
    this.clamped = null;
    this.issueOffset = 0;
    this.cancelRestore();
    this.scroll.current?.scrollTo({ y: 0, animated: false });
  };

  scrollToEnd = () => {
    this.returnRow = undefined;
    this.issueOffset = 0;
    this.nearEnd = true;
    this.pendingEnd = true;
    this.scroll.current?.scrollToEnd({ animated: false });
  };

  private onContentSizeChange = () => {
    if (this.pendingEnd) {
      this.scroll.current?.scrollToEnd({ animated: false });
      this.pendingEnd = false;
    }
    if (this.issueOffset || this.returnRow) this.scrollToIssueOffset();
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
    this.returnRow = undefined;
    this.issueOffset = 0;
    this.scroll.current?.scrollTo({ y: Math.max(0, target - 16), animated: false });
    AccessibilityInfo.sendAccessibilityEvent?.(node, 'focus');
    return true;
  };

  private scrollToIssueOffset = () => {
    const scroll = this.scroll.current?.getNativeScrollRef();
    if (!scroll) return;
    const viewport = scroll.getBoundingClientRect();
    const max = Math.max(0, scroll.scrollHeight - viewport.height);
    const anchor = this.returnRow;
    const rect = anchor && this.rows.get(anchor.id)?.getBoundingClientRect?.();
    if (anchor && rect?.height && viewport.height) {
      const target = scroll.scrollTop + rect.top + rect.height * anchor.fraction
        - viewport.top - viewport.height * anchor.viewportFraction;
      this.scroll.current?.scrollTo({ y: Math.max(0, Math.min(target, max)), animated: false });
      // Comments below the history may still be loading. A short first
      // layout clamps this scroll, so keep the row through later layouts
      // until the reader interacts with the pane.
      this.issueOffset = 0;
      return;
    }
    if (anchor && !this.issueOffset) return;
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
    this.pendingEnd = false;
    this.returnRow = undefined;
    this.dragging = true;
    this.issueOffset = 0;
    this.clamped = null;
    this.cancelRestore();
  };

  render() {
    return (
      <ScrollView ref={this.scroll} testID="issue-detail-pane" style={this.props.style}
        contentContainerStyle={this.props.contentContainerStyle} keyboardShouldPersistTaps="handled"
        onTouchStart={() => { this.returnRow = undefined; }}
        onContentSizeChange={this.onContentSizeChange}
        onLayout={this.props.onNearEndChange && (() => {
          // Loading the composer can resize the viewport after the transcript was restored.
          if (this.returnRow || this.issueOffset) this.scrollToIssueOffset();
          else if (this.nearEnd) this.scroll.current?.scrollToEnd({ animated: false });
        })}
        scrollEventThrottle={16} onScroll={(this.props.onOffsetChange || this.props.onNearEndChange) && (({ nativeEvent }) => {
          if (this.props.onNearEndChange && nativeEvent.contentSize && nativeEvent.layoutMeasurement) {
            this.nearEnd = nativeEvent.contentSize.height - nativeEvent.layoutMeasurement.height - nativeEvent.contentOffset.y < 32;
            // Native scroll confirms the jump or supersedes it, including focus-driven scrolling.
            this.pendingEnd = false;
            this.props.onNearEndChange(this.nearEnd);
          }
          if (!this.issueOffset) this.props.onOffsetChange?.(nativeEvent.contentOffset.y);
        })}
        onScrollBeginDrag={this.startDragging}
        onScrollEndDrag={() => { this.dragging = false; }}>
        <RunOutputParagraphContext.Provider value={this.setParagraph}>
          <ReadingRowContext.Provider value={this.setRow}>
            <FocusIssueContentContext.Provider value={this.focusContent}>{this.props.children}</FocusIssueContentContext.Provider>
          </ReadingRowContext.Provider>
        </RunOutputParagraphContext.Provider>
      </ScrollView>
    );
  }
}
