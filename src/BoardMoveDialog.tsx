import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { AppState, Modal, ScrollView, View, type GestureResponderEvent } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { readBoardRows } from './board';
import { commitBoardMove, planBoardMove, type BoardMove } from './boardMoves';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import type { Issue } from './issues';
import type { IssueWriteScope } from './issueMutations';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';

type Props = {
  scope: IssueWriteScope & { projectId: string };
  source: Issue;
  groups: { status: string; name: string; key: string }[];
  invalidation: number;
  close: () => void;
  changed: (issue: Issue) => void;
};
type Frame = { x: number; y: number; width: number; height: number };
type Drag = { area?: Frame; slots: { id: string; frame: Frame }[] };
export function boardDropSlot(x: number, y: number, viewport: Frame, frames: Drag['slots']) {
  const inside = (v: Frame) => x >= v.x && y >= v.y && x <= v.x + v.width && y <= v.y + v.height;
  return inside(viewport) ? frames.find((v) => inside(v.frame))?.id : undefined;
}
const end = ':end';
function measure(node: View | null) {
  return new Promise<Frame | undefined>((resolve) => {
    if (!node) {
      resolve(undefined);
      return;
    }
    node.measureInWindow((x, y, width, height) =>
      resolve(width > 0 && height > 0 ? { x, y, width, height } : undefined)
    );
  });
}
export function BoardMoveDialog({ scope, source, groups, invalidation, close, changed }: Props) {
  const { styles } = useContext(ThemeContext);
  const [status, setStatus] = useState(source.status);
  const [statusMenu, setStatusMenu] = useState(false);
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [plan, setPlan] = useState<BoardMove>();
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState('');
  const [missed, setMissed] = useState(false);
  const cursor = pages.at(-1) ?? null;
  const read = useCallback(
    () =>
      readBoardRows(
        scope.connection,
        scope.workspace,
        scope.projectId,
        { key: 'status:' + status, status },
        cursor
      ),
    [scope.connection, scope.workspace, scope.projectId, status, cursor]
  );
  const page = useForegroundRead(read, 20_000, invalidation);
  const action = useWorkspaceWrite(source.id);
  const viewport = useRef<View>(null);
  const nodes = useRef(new Map<string, View>());
  const drag = useRef<Drag>(undefined);
  const mounted = useRef(true);
  const statusLabel = groups.find((g) => g.status === status)?.name || status;
  const live = () => mounted.current && AppState.currentState === 'active';
  const cancel = useCallback(() => {
    drag.current = undefined;
    setDragging(false);
    setHover('');
  }, []);
  useEffect(() => {
    mounted.current = true;
    const sub = AppState.addEventListener('change', (v) => {
      if (v !== 'active') cancel();
    });
    return () => {
      mounted.current = false;
      drag.current = undefined;
      sub.remove();
    };
  }, [cancel]);
  function prepare(slot: string) {
    if (!page.data || action.busy || !live()) return;
    setMissed(false);
    void action.run(async (current) => {
      const next = await planBoardMove(
        scope,
        source,
        status,
        slot === end ? null : slot,
        () => current() && live()
      );
      if (current()) setPlan(next);
      return '';
    }, page.refresh);
  }
  async function start() {
    const state: Drag = { slots: [] };
    drag.current = state;
    setMissed(false);
    setDragging(true);
    setHover('');
    const [area, slots] = await Promise.all([
      measure(viewport.current),
      Promise.all([...nodes.current].map(async ([id, v]) => ({ id, frame: await measure(v) }))),
    ]);
    if (drag.current !== state) return;
    state.area = area;
    state.slots = slots.flatMap((v) => (v.frame ? [{ id: v.id, frame: v.frame }] : []));
  }
  function move(event: GestureResponderEvent, release: boolean) {
    const state = drag.current;
    if (!state) return;
    const { pageX: x, pageY: y, touches } = event.nativeEvent;
    if (touches.length > 1) {
      cancel();
      return;
    }
    const hit = state.area && boardDropSlot(x, y, state.area, state.slots);
    if (!release) {
      setHover(hit || '');
      return;
    }
    cancel();
    if (hit) prepare(hit);
    else setMissed(true);
  }
  function target(id: string, label: string) {
    return (
      <View
        key={id}
        collapsable={false}
        ref={(v) => {
          if (v) nodes.current.set(id, v);
          else nodes.current.delete(id);
        }}
      >
        <Button title={label} secondary={hover !== id} disabled={action.busy} onPress={() => prepare(id)} />
      </View>
    );
  }
  return (
    <Modal
      visible
      animationType="none"
      onRequestClose={() => {
        if (!action.busy) close();
      }}
    >
      <SafeAreaView style={styles.root} accessibilityViewIsModal onLayout={cancel}>
        <View style={[styles.paneContent, { flex: 1 }]}>
          <View style={styles.actions}>
            <Button secondary title="返回看板" onPress={close} disabled={action.busy} />
          </View>
          <Text accessibilityRole="header" style={styles.detailTitle}>
            移动 {source.identifier}
          </Text>
          <Text style={styles.body} numberOfLines={2}>
            {source.title}
          </Text>
          <Button
            title={'目标状态 · ' + statusLabel}
            secondary
            expanded={statusMenu}
            disabled={action.busy || dragging}
            onPress={() => setStatusMenu(!statusMenu)}
          />
          {statusMenu ? (
            <ScrollView>
              {groups.map((group) => (
                <Button
                  key={group.key}
                  title={group.name}
                  secondary={group.status !== status}
                  onPress={() => {
                    setStatus(group.status);
                    setStatusMenu(false);
                    setPages([null]);
                    setPlan(undefined);
                  }}
                />
              ))}
            </ScrollView>
          ) : plan ? (
            <ScrollView contentContainerStyle={styles.form}>
              <Text style={styles.label}>确认移动到{statusLabel}</Text>
              <Text style={styles.body}>
                {plan.dropBefore
                  ? '置于 ' +
                    (page.data?.issues.find((i) => i.id === plan.dropBefore)?.identifier || '目标议题') +
                    ' 之前'
                  : '置于本状态组末尾'}
              </Text>
              {plan.handoff && (
                <Text style={styles.body}>
                  {plan.handoff.handler ? '工作流将交接给 ' + plan.handoff.handler.id : '当前负责人保持不变。'}
                </Text>
              )}
              <Button
                title="确认移动议题"
                disabled={action.busy || !page.data}
                onPress={() =>
                  void action.run(async (current) => {
                    const saved = await commitBoardMove(scope, plan, () => current() && live());
                    if (current()) changed(saved);
                    return '已移动议题。';
                  }, page.refresh)
                }
              />
              <Button
                title="重新选择位置"
                danger
                secondary
                disabled={action.busy}
                onPress={() => setPlan(undefined)}
              />
            </ScrollView>
          ) : (
            <>
              <Text style={styles.rowCaption}>将手柄拖至目标位置，或点选目标。</Text>
              <View
                accessible
                accessibilityLabel={'拖动 ' + source.identifier}
                onStartShouldSetResponder={() => !!page.data && !action.busy}
                onResponderGrant={() => void start()}
                onResponderMove={(e) => move(e, false)}
                onResponderRelease={(e) => move(e, true)}
                onResponderTerminationRequest={() => false}
                onResponderTerminate={cancel}
                style={styles.listRow}
              >
                <Text style={styles.rowTitle}>
                  {dragging ? '移动中 · ' + source.identifier : '⠿  拖动 ' + source.identifier}
                </Text>
              </View>
              {missed && <Text style={styles.notice}>已取消移动。请在目标位置松开手柄，或直接点选。</Text>}
              <ReadStatus {...page} label="目标位置" onRefresh={() => void page.refresh()} />
              <View ref={viewport} collapsable={false} style={{ flex: 1 }}>
                <ScrollView
                  scrollEnabled={!dragging}
                  contentContainerStyle={styles.field}
                  keyboardShouldPersistTaps="handled"
                >
                  {page.data?.issues
                    .filter((i) => i.id !== source.id)
                    .map((i) => target(i.id, '移到 ' + i.identifier + ' · ' + i.title + ' 之前'))}
                  {page.data && !page.data.nextCursor && target(end, '移到此状态组末尾')}
                  {pages.length > 1 && (
                    <Button
                      title="上一页位置"
                      secondary
                      disabled={dragging}
                      onPress={() => setPages(pages.slice(0, -1))}
                    />
                  )}
                  {page.data?.nextCursor && (
                    <Button
                      title="下一页位置"
                      secondary
                      disabled={dragging}
                      onPress={() => setPages([...pages, page.data!.nextCursor])}
                    />
                  )}
                </ScrollView>
              </View>
            </>
          )}
          <WriteNotice text={action.notice} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}
