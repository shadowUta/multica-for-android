import { useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import RotateCw from 'lucide-react-native/icons/rotate-cw';
import CircleStop from 'lucide-react-native/icons/circle-stop';
import ArrowLeft from 'lucide-react-native/icons/arrow-left';
import { AppState, View } from 'react-native';
import { AuthError } from './auth';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { canCancelRun, readRunCommand, runCommand, type RunCommand, type RunCommandScope } from './runControls';
import { useRead } from './useRead';

const names = { cancel: '取消运行', rerun: '重新运行' };
export function RunCommandActions({ scope, status, verify, refresh }: {
  scope: RunCommandScope; status: string; verify: () => Promise<void>; refresh: () => void;
}) {
  const { styles } = useContext(ThemeContext);
  const [choice, setChoice] = useState<RunCommand>();
  const [notice, setNotice] = useState('');
  const [canClose, setCanClose] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(false);
  const lock = useRef(false);
  const { storage } = scope;
  const read = useCallback(() => readRunCommand(storage), [storage]);
  const journal = useRead(read, 60_000);
  useLayoutEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function execute(action: RunCommand | 'check' | 'close') {
    if (lock.current) return;
    lock.current = true;
    setBusy(true); setCanClose(false); setNotice('');
    try {
      const result = await runCommand(scope, action, verify, () => live.current && AppState.currentState === 'active');
      if (live.current) {
        setCanClose(result.canClose === true);
        setNotice(result.pending ? '服务结果待核对，请查询运行记录。' : result.id ? '已核对运行 · ' + result.id : '本机核对已结束。');
        setChoice(undefined);
      }
    } catch (error) {
      if (live.current) setNotice(error instanceof AuthError && ['forbidden', 'missing'].includes(error.kind)
        ? '当前账号无法操作此运行。' : '操作未完成，请刷新并核对运行记录。');
    } finally {
      lock.current = false;
      if (live.current) { setBusy(false); void journal.refresh(); refresh(); }
    }
  }
  return <View style={styles.field}>
    {journal.error ? <ReadStatus {...journal} onRefresh={() => void journal.refresh()} /> :
      journal.data ? <>
        <Text style={styles.notice}>{names[journal.data.command]}结果待核对</Text>
        <Button title="查询本次运行操作" secondary disabled={busy} onPress={() => void execute('check')} />
        {canClose && <Button title="已在服务端确认请求结束且未执行，结束核对" secondary disabled={busy}
          onPress={() => void execute('close')} />}
      </> : journal.data === null && (choice ? <>
        <Text style={styles.label}>{names[choice]} · {scope.runId}</Text>
        <Text style={styles.body}>{choice === 'cancel' ? '确认后将停止此运行。' :
          '服务将使用原智能体重新运行，可能替换同一议题和智能体尚未开始的排队任务。'}</Text>
        <Button icon={choice === 'cancel' ? CircleStop : RotateCw} danger={choice === 'cancel'} title={'确认' + names[choice]} disabled={busy || choice === 'cancel' && !canCancelRun(status)}
          onPress={() => void execute(choice)} />
        <Button title="返回运行详情" icon={ArrowLeft} secondary disabled={busy} onPress={() => setChoice(undefined)} />
      </> : <View style={styles.actions}>
        {canCancelRun(status) && <Button title={names.cancel} icon={CircleStop} danger onPress={() => setChoice('cancel')} />}
        <Button title={names.rerun} icon={RotateCw} secondary onPress={() => setChoice('rerun')} />
      </View>)}
    {!!notice && <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text>}
  </View>;
}
