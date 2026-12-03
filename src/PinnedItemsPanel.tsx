import {useCallback, useContext, useMemo, useRef, useState} from 'react';
import {View} from 'react-native';
import ArrowDown from 'lucide-react-native/icons/arrow-down';
import ArrowUp from 'lucide-react-native/icons/arrow-up';
import Pin from 'lucide-react-native/icons/pin';
import PinOff from 'lucide-react-native/icons/pin-off';
import {AuthError} from './auth';
import {Button, IconButton, ReadStatus, Text, ThemeContext} from './controls';
import {useRead} from './useRead';
import type {IssueWriteScope} from './issueMutations';
import {listPins, movePin, pinDetails, pinLabels, setPin, type PinCandidate, type PinTarget} from './workspacePins';

type Row = Awaited<ReturnType<typeof listPins>>[number];
type Open = (pin: PinTarget, project: string|null) => void;
const pageSize = 10;

function PinnedRow({scope, row, busy, first, last, move, remove, open, invalidation}: {
  scope: IssueWriteScope; row: Row; first: boolean; last: boolean; busy: boolean; invalidation: number;
  move: (step: -1|1) => void; remove: () => void; open: Open;
}) {
  const {styles} = useContext(ThemeContext);
  const {kind,id} = row;
  const read = useRead(useCallback(() => pinDetails(scope, {kind,id}), [scope,kind,id]), 30_000, invalidation);
  const details = read.error ? undefined : read.data;
  const title = details?.title || (read.error ? '暂时无法查看的' + pinLabels[kind] : '正在读取' + pinLabels[kind]);
  return <View style={styles.listRow}>
    <Button title={title} accessibilityLabel={'打开置顶' + pinLabels[kind] + ' ' + title} secondary
      disabled={!details || busy} onPress={() => {if (details) open(row, details.project);}} />
    <View style={styles.actions}>
      <Text style={styles.rowCaption}>{pinLabels[kind]}</Text>
      <IconButton icon={ArrowUp} label={'上移 ' + title} disabled={first || busy} onPress={() => move(-1)} />
      <IconButton icon={ArrowDown} label={'下移 ' + title} disabled={last || busy} onPress={() => move(1)} />
      <Button title="取消置顶" accessibilityLabel={'取消置顶 ' + title} icon={PinOff} secondary danger disabled={busy} onPress={remove} />
    </View>
  </View>;
}

export function WorkspacePins({workspace,connection,userId,candidates,openItem,invalidation,disabled}: IssueWriteScope & {
  candidates: PinCandidate[]; openItem: Open; invalidation: number; disabled: boolean;
}) {
  const {styles} = useContext(ThemeContext);
  const scope = useMemo(() => ({workspace,connection,userId}), [workspace,connection,userId]);
  const [expanded,setExpanded] = useState(false);
  const [page,setPage] = useState(0);
  const [notice,setNotice] = useState('');
  const [busy,setBusy] = useState(false);
  const running = useRef(false);
  const read = useRead(useCallback(() => listPins(scope), [scope]), 30_000, invalidation, undefined, expanded && !disabled);
  const pins = read.error ? undefined : read.data;
  const lastPage = Math.max(0, Math.ceil((pins?.length || 0) / pageSize) - 1);
  const currentPage = Math.min(page, lastPage);
  const shown = pins?.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const available = candidates.filter(item => !pins?.some(p => p.kind === item.kind && p.id === item.id));
  async function change(action: () => Promise<void>) {
    if (running.current || !pins) return;
    running.current = true;
    setBusy(true); setNotice('');
    try { await action(); }
    catch (e) {
      setNotice(e instanceof AuthError && e.kind === 'conflict' ? '置顶已在其他位置更改，请按最新顺序重试。' : '未能确认更改，请刷新置顶后重试。');
    } finally {
      await read.refresh();
      running.current = false; setBusy(false);
    }
  }
  return <View style={styles.field}>
    <Button icon={Pin} title="我的置顶" secondary disabled={disabled || busy} expanded={expanded}
      onPress={() => {setExpanded(!expanded);setNotice('');}} />
    {expanded && <View style={styles.field}>
      <ReadStatus {...read} label="我的置顶" onRefresh={() => void read.refresh()} />
      {pins && !pins.length && <Text style={styles.rowCaption}>搜索议题、项目或视图，即可将结果置顶到自己的账号。</Text>}
      {shown?.map((row,i) => <PinnedRow key={row.pinId} scope={scope} row={row} invalidation={invalidation}
        first={currentPage === 0 && i === 0} last={currentPage === lastPage && i === shown.length - 1}
        busy={disabled || busy} open={openItem} remove={() => void change(() => setPin(scope,row,false))}
        move={direction => void change(() => movePin(scope,pins!,row.pinId,direction))} />)}
      {lastPage > 0 && <View style={styles.actions}>
        <Button secondary title="上一页置顶" disabled={!currentPage || busy} onPress={() => setPage(currentPage-1)} />
        <Button secondary title="下一页置顶" disabled={currentPage===lastPage || busy} onPress={() => setPage(currentPage+1)} />
      </View>}
      {pins && !!available.length && <Text style={styles.label}>置顶搜索结果</Text>}
      {pins && available.map(item => <Button key={item.kind + '/' + item.id} title={item.title}
        accessibilityLabel={'置顶' + pinLabels[item.kind] + ' ' + item.title} secondary icon={Pin}
        disabled={busy || disabled} onPress={() => void change(() => setPin(scope,item,true))} />)}
      {!!notice && <Text accessibilityRole="alert" style={styles.notice}>{notice}</Text>}
    </View>}
  </View>;
}
