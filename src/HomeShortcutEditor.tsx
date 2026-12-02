import { useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react';
import { AppState, ScrollView, View, type GestureResponderEvent, type LayoutRectangle } from 'react-native';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import Minus from 'lucide-react-native/icons/minus';
import { ActionPressable, Text, ThemeContext, UiIcon } from './controls';
import type { workspaceDestinations, WorkspaceTab } from './NavigationShell';

type Shortcut = (typeof workspaceDestinations)[number];
export type HomeScrollMetrics = { offset: number; contentHeight: number; height: number };
type Drag = {
  index: number; target: number; startY: number; pageY: number; startOffset: number;
  frames: LayoutRectangle[]; top?: number; moved: boolean;
};
const gap = 8;

export function HomeShortcutEditor({ selected, reorder, remove, scroll, metrics, onDragging }: {
  selected: Shortcut[]; reorder: (order: WorkspaceTab[]) => void; remove: (id: WorkspaceTab) => void;
  scroll: RefObject<ScrollView | null>; metrics: RefObject<HomeScrollMetrics>; onDragging: (active: boolean) => void;
}) {
  const { colors, styles } = useContext(ThemeContext);
  const layouts = useRef(new Map<WorkspaceTab, LayoutRectangle>());
  const drag = useRef<Drag | undefined>(undefined);
  const [preview, setPreview] = useState<{ index: number; target: number; translation: number }>();
  const currentOrder = selected.map(item => item.tab).join(',');

  const cancel = useCallback(() => {
    if (!drag.current) return;
    drag.current = undefined;
    setPreview(undefined);
    onDragging(false);
  }, [onDragging]);
  useEffect(() => cancel, [cancel, currentOrder]);

  function move(index: number, target: number) {
    if (index === target || target < 0 || target >= selected.length) return;
    const order = selected.map(item => item.tab);
    const [item] = order.splice(index, 1);
    order.splice(target, 0, item);
    reorder(order);
  }
  const update = useCallback((state: Drag) => {
    const source = state.frames[state.index];
    const first = state.frames[0], last = state.frames[state.frames.length - 1];
    const delta = state.pageY - state.startY + metrics.current.offset - state.startOffset;
    const minimum = first.y - source.y;
    const maximum = last.y + last.height - source.height - source.y;
    const translation = Math.max(minimum, Math.min(delta, maximum));
    const center = source.y + source.height / 2 + translation;
    let target = state.index;
    if (delta < 0 && translation === minimum) target = 0;
    else if (delta > 0 && translation === maximum) target = state.frames.length - 1;
    else if (translation > 0) {
      while (target < state.frames.length - 1 && center >= state.frames[target + 1].y + state.frames[target + 1].height / 2) target++;
    } else {
      while (target > 0 && center <= state.frames[target - 1].y + state.frames[target - 1].height / 2) target--;
    }
    state.target = target;
    setPreview({ index: state.index, target, translation });
  }, [metrics]);

  const dragging = !!preview;
  useEffect(() => {
    if (!dragging) return;
    const listener = AppState.addEventListener('change', state => { if (state !== 'active') cancel(); });
    const timer = setInterval(() => {
      const state = drag.current;
      if (!state?.moved || state.top === undefined) return;
      const { offset, height, contentHeight } = metrics.current;
      const edge = Math.min(64, height / 4);
      const localY = state.pageY - state.top;
      const distance = localY < edge ? localY - edge : Math.max(0, localY - height + edge);
      if (!distance) return;
      const step = Math.sign(distance) * Math.min(18, Math.ceil(Math.abs(distance) / 3));
      const next = Math.max(0, Math.min(offset + step, contentHeight - height));
      if (next === offset) return;
      metrics.current.offset = next;
      scroll.current?.scrollTo({ y: next, animated: false });
      update(state);
    }, 32);
    return () => { listener.remove(); clearInterval(timer); };
  }, [cancel, dragging, metrics, scroll, update]);

  function start(index: number, event: GestureResponderEvent) {
    if (selected.length < 2 || drag.current) return false;
    const frames = selected.flatMap(item => layouts.current.get(item.tab) ?? []);
    if (frames.length !== selected.length || frames.some((frame, i) => frame.height <= 0 || (i > 0 && frame.y <= frames[i-1].y))) return false;
    const pageY = event.nativeEvent.pageY;
    const state: Drag = { index, target: index, frames, startY: pageY, pageY, startOffset: metrics.current.offset, moved: false };
    drag.current = state;
    onDragging(true);
    update(state);
    scroll.current?.getNativeScrollRef?.()?.measureInWindow((_x, y) => { if (drag.current === state) state.top = y; });
    return true;
  }
  function track(event: GestureResponderEvent) {
    const state = drag.current;
    if (!state) return;
    if (event.nativeEvent.touches.length > 1) { cancel(); return; }
    state.pageY = event.nativeEvent.pageY;
    state.moved ||= Math.abs(state.pageY - state.startY) > 4;
    if (state.moved) update(state);
  }
  function drop(event: GestureResponderEvent) {
    track(event);
    const state = drag.current;
    if (state?.moved) move(state.index, state.target);
    cancel();
  }

  return <View style={{ gap }}>
    {selected.map((item, index) => {
      const active = preview?.index === index;
      const height = drag.current?.frames[preview?.index ?? -1]?.height ?? 0;
      let translation = active ? preview.translation : 0;
      if (preview && index > preview.index && index <= preview.target) translation = -(height + gap);
      if (preview && index < preview.index && index >= preview.target) translation = height + gap;
      const adjustable = selected.length > 1;
      return <View key={item.tab} testID={'shortcut-row-' + item.tab}
        onLayout={event => layouts.current.set(item.tab, event.nativeEvent.layout)}
        style={[styles.syncRow, active && styles.navigationSelected, {
          transform: [{ translateY: translation }], zIndex: active ? 1 : 0, borderRadius: 8,
        }]}>
        <UiIcon icon={item.icon} color={colors.muted} />
        <Text style={[styles.rowTitle, styles.syncSummary]}>{item.title}</Text>
        <View accessible focusable accessibilityRole="adjustable" accessibilityLabel={'调整' + item.title + '顺序'}
          accessibilityHint="拖动调整位置，或使用前移、后移动作。"
          accessibilityState={{ disabled: !adjustable }}
          accessibilityValue={{ min: 1, max: selected.length, now: index+1, text: '第' + (index+1) + '项，共' + selected.length + '项' }}
          accessibilityActions={[
            ...(index > 0 ? [{ name: 'decrement', label: '前移' }] : []),
            ...(index < selected.length - 1 ? [{ name: 'increment', label: '后移' }] : []),
          ]}
          onAccessibilityAction={({ nativeEvent }) => {
            if (drag.current) return;
            if (nativeEvent.actionName === 'decrement') move(index, index-1);
            if (nativeEvent.actionName === 'increment') move(index, index+1);
          }}
          style={[styles.iconButton, !adjustable && styles.disabled]}
          onStartShouldSetResponder={({ nativeEvent }) => adjustable && nativeEvent.pageX > 36 && nativeEvent.touches.length === 1}
          onResponderGrant={event => start(index, event)} onResponderMove={track} onResponderRelease={drop}
          onResponderTerminationRequest={() => !drag.current} onResponderTerminate={cancel}>
          <UiIcon icon={GripVertical} color={colors.muted} />
        </View>
        <ActionPressable accessibilityRole="button" accessibilityLabel={'移除' + item.title}
          onPress={() => remove(item.tab)} disabled={dragging}
          style={({pressed}) => [styles.iconButton, styles.dangerButton, pressed && styles.pressed]}>
          <UiIcon icon={Minus} color={colors.errorText} size={20} />
        </ActionPressable>
      </View>;
    })}
  </View>;
}
