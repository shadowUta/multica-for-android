import { useCallback, useContext, useState } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ConfirmAction, Field } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import {
  changeQueue,
  changeWakeup,
  pendingTurns,
  readTurnRestores,
  readWakeups,
  retryWake,
  takeTurnRestore,
  timingFor,
  type QueueChange,
  type RestoredTurn,
  type TurnScope,
  type Wakeup,
} from './chatTurns';
import { readableDate, stateLabel } from './workflowDisplay';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
type Props = {
  scope: TurnScope;
  disabled: boolean;
  canImport: boolean;
  onRestore: (r: RestoredTurn) => Promise<void>;
  onSteer: (head: string) => void;
  changed: () => void;
};
const titles = { queue: '跟进队列', restore: '可取回的草稿', wakeup: '定时唤醒' };
type Tab = keyof typeof titles;
export function ChatTurnControls(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button secondary title="会话任务" disabled={props.disabled} onPress={() => setOpen(true)} />
      {open && !props.disabled && <TurnDialog {...props} close={() => setOpen(false)} />}
    </>
  );
}
type DialogProps = Props & { close: () => void };
function TurnDialog(p: DialogProps) {
  const { styles } = useContext(ThemeContext);
  const [tab, setTab] = useState<Tab>('queue');
  const action = useWorkspaceWrite(p.scope.sessionId);
  return (
    <Modal
      visible
      animationType="none"
      onRequestClose={() => {
        if (!action.busy) p.close();
      }}
    >
      <SafeAreaView accessibilityViewIsModal style={styles.root}>
        <ScrollView contentContainerStyle={styles.paneContent} keyboardShouldPersistTaps="handled">
          <Button secondary title="返回会话" disabled={action.busy} onPress={p.close} />
          <Text accessibilityRole="header" style={styles.workspaceTitle}>
            会话任务
          </Text>
          <View style={styles.actions}>
            {(Object.keys(titles) as Tab[]).map((t) => (
              <Button
                key={t}
                title={titles[t]}
                secondary={tab !== t}
                disabled={action.busy}
                onPress={() => {
                  action.clearNotice();
                  setTab(t);
                }}
              />
            ))}
          </View>
          {tab === 'queue' ? (
            <QueuePage {...p} action={action} restores={() => setTab('restore')} />
          ) : tab === 'wakeup' ? (
            <WakePage {...p} action={action} />
          ) : (
            <RestorePage {...p} action={action} />
          )}
          <WriteNotice text={action.notice} />
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}
type PageProps = DialogProps & { action: ReturnType<typeof useWorkspaceWrite> };
function QueuePage({ scope, action, onSteer, close, restores, changed }: PageProps & { restores: () => void }) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(
    () => pendingTurns(scope),
    [scope.connection, scope.workspace.id, scope.workspace.slug, scope.userId, scope.sessionId]
  );
  const snapshot = useForegroundRead(read, 7000, 0);
  const q = snapshot.data;
  function modify(id: string, op: QueueChange) {
    if (!q) return;
    void action.run(async (live) => {
      await changeQueue(scope, q, id, op, live);
      if (live()) {
        changed();
        if (op === 'edit') restores();
      }
      return op === 'edit' ? '已从队列取回，可继续编辑。' : '队列已更新。';
    }, snapshot.refresh);
  }
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="跟进队列" onRefresh={() => void snapshot.refresh()} />
      {q &&
        (!q.head ? (
          <Text style={styles.body}>目前没有待处理的回复。</Text>
        ) : (
          <>
            <Text style={styles.label}>当前回复 · {stateLabel(q.status)}</Text>
            {!!q.reason && <Text style={styles.body}>{q.reason}</Text>}
            {q.steer && (
              <Button
                title="向正在生成的回复补充说明"
                disabled={action.busy}
                onPress={() => {
                  onSteer(q.head);
                  close();
                }}
              />
            )}
            <ConfirmAction
              title="停止当前回复"
              prompt="停止当前任务？剩余跟进消息仍会按队列执行。"
              disabled={action.busy}
              run={() => modify(q.head, 'stop')}
            />
            {q.items.map((t, i) => (
              <View key={t.id} style={styles.field}>
                <Text style={styles.label}>第 {i + 1} 条跟进</Text>
                <Text selectable style={styles.body}>
                  {t.wakeup ? '定时唤醒' : t.text}
                </Text>
                {!t.wakeup && (
                  <ConfirmAction
                    title="取回编辑"
                    prompt="从队列撤回这条消息并保留正文与附件？"
                    disabled={action.busy}
                    run={() => modify(t.id, 'edit')}
                  />
                )}
                {['running', 'dispatched', 'waiting_local_directory'].includes(q.status) && (
                  <ConfirmAction
                    title="立即处理此条"
                    prompt="停止当前回复，接下来处理这条跟进？"
                    disabled={action.busy}
                    run={() => modify(t.id, 'now')}
                  />
                )}
                <ConfirmAction
                  title="移除这条跟进"
                  prompt="从队列删除这条跟进消息？"
                  disabled={action.busy}
                  run={() => modify(t.id, 'remove')}
                />
              </View>
            ))}
            {q.items.length > 0 && (
              <ConfirmAction
                title="清空跟进队列"
                prompt={'清除 ' + q.items.length + ' 条排队消息？当前回复将继续。'}
                disabled={action.busy}
                run={() => modify(q.head, 'clear')}
              />
            )}
          </>
        ))}
    </View>
  );
}
function RestorePage({ scope, action, onRestore, canImport, close }: PageProps) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(
    () => readTurnRestores(scope),
    [scope.connection, scope.workspace.id, scope.workspace.slug, scope.userId, scope.sessionId]
  );
  const snapshot = useForegroundRead(read, 15000, 0);
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="可取回的草稿" onRefresh={() => void snapshot.refresh()} />
      {snapshot.data && !snapshot.data.length && <Text style={styles.body}>没有待取回的草稿。</Text>}
      {snapshot.data?.map((r) => (
        <View key={r.id} style={styles.field}>
          <Text selectable style={styles.body}>
            {r.content}
          </Text>
          {r.files.map((f) => (
            <Text key={f.id} style={styles.rowCaption}>
              {f.name}
            </Text>
          ))}
          <Button
            title="追加到输入框"
            disabled={action.busy || !canImport}
            onPress={() =>
              void action.run(async (live) => {
                await takeTurnRestore(scope, r, onRestore, live);
                if (live()) close();
                return '';
              }, snapshot.refresh)
            }
          />
        </View>
      ))}
    </View>
  );
}
const wakeLabels: Record<string, string> = {
  active: '等待中',
  cancelled: '已取消',
  fired: '已触发',
  expired: '已到期',
  at: '提醒',
  check: '定期检查',
  condition: '条件检查',
};
function WakePage({ scope, action, changed }: PageProps) {
  const { styles } = useContext(ThemeContext);
  const read = useCallback(
    () => readWakeups(scope),
    [scope.connection, scope.workspace.id, scope.workspace.slug, scope.userId, scope.sessionId]
  );
  const snapshot = useForegroundRead(read, 12000, 0);
  const [edit, setEdit] = useState<Wakeup>();
  const [time, setTime] = useState('');
  const [minutes, setMinutes] = useState('');
  function modify(w: Wakeup, op: 'retry' | 'cancel' | 'reschedule') {
    void action.run(async (live) => {
      const timing = op === 'reschedule' ? timingFor(w, time, minutes) : undefined;
      await changeWakeup(scope, w, op, live, timing);
      if (live()) {
        setEdit(undefined);
        changed();
      }
      return '唤醒已更新。';
    }, snapshot.refresh);
  }
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="定时唤醒" onRefresh={() => void snapshot.refresh()} />
      {snapshot.data && !snapshot.data.length && (
        <Text style={styles.body}>还没有定时唤醒。可在会话中告诉智能体何时提醒，或需要检查的条件。</Text>
      )}
      {snapshot.data?.map((w) => (
        <View key={w.id} style={styles.field}>
          <Text style={styles.label}>
            {w.title} · {wakeLabels[w.status] ?? w.status}
          </Text>
          <Text style={styles.rowCaption}>
            {wakeLabels[w.kind] ?? w.kind}
            {w.status === 'active' ? ' · 下次 ' + readableDate(w.next) : ''}
          </Text>
          {!!w.instruction && (
            <Text selectable style={styles.body}>
              {w.instruction}
            </Text>
          )}
          {!!w.note && <Text style={styles.body}>{w.note}</Text>}
          {!!w.error && <Text style={styles.notice}>{w.error}</Text>}
          {w.status === 'active' &&
            (edit?.id === w.id ? (
              <View style={styles.field}>
                <Field
                  label={w.kind === 'at' ? '提醒时间（含时区）' : '截止时间（含时区）'}
                  value={time}
                  set={setTime}
                  editable={!action.busy}
                />
                <View style={styles.actions}>
                  {[1, 24, 72].map((hours) => (
                    <Button
                      key={hours}
                      title={hours + ' 小时后'}
                      secondary
                      disabled={action.busy}
                      onPress={() => setTime(new Date(Date.now() + hours * 3600000).toISOString())}
                    />
                  ))}
                </View>
                {w.kind === 'check' && (
                  <Field label="检查间隔（分钟）" value={minutes} set={setMinutes} editable={!action.busy} />
                )}
                <Button title="保存时间" disabled={action.busy} onPress={() => modify(edit, 'reschedule')} />
                <Button secondary title="取消调整" disabled={action.busy} onPress={() => setEdit(undefined)} />
              </View>
            ) : (
              <Button
                title="调整时间"
                secondary
                disabled={action.busy}
                onPress={() => {
                  setTime(w.kind === 'at' ? w.at : w.deadline);
                  setMinutes(String(w.interval / 60));
                  setEdit(w);
                }}
              />
            ))}
          {w.status === 'active' && (
            <ConfirmAction
              title="取消唤醒"
              prompt={'停止「' + w.title + '」？'}
              disabled={action.busy}
              run={() => modify(w, 'cancel')}
            />
          )}
          {retryWake(w) && (
            <ConfirmAction
              title="重试唤醒报告"
              prompt="重新运行这次失败的报告？"
              disabled={action.busy}
              run={() => modify(w, 'retry')}
            />
          )}
        </View>
      ))}
    </View>
  );
}
