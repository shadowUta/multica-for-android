import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import Trash2 from 'lucide-react-native/icons/trash-2';
import { AuthError } from './auth';
import { Button, Text, ThemeContext } from './controls';
import { checkIssueDeletion, deleteReviewedIssue, mayDeleteIssue } from './issueDeletion';
import type { IssueWriteScope } from './issueMutations';
import type { Issue } from './issues';
import { useRead } from './useRead';
import { writeErrorMessage, WriteNotice } from './WorkspaceWrite';

export function IssueDeletionAction({ connection, workspace, userId, issueId, issue, disabled, invalidation,
  onBusy, onChanged, onClosed }: IssueWriteScope & {
  issueId: string; issue?: Issue; disabled: boolean; invalidation: number; onBusy: (busy: boolean) => void;
  onChanged: () => void; onClosed: (id: string, outcome: 'deleted' | 'unavailable') => void;
}) {
  const { styles } = useContext(ThemeContext);
  const { id, name, slug } = workspace;
  const scope = useMemo(() => ({ connection, workspace: { id, name, slug }, userId }), [connection, id, name, slug, userId]);
  const creatorId = issue?.creatorId;
  const creatorType = issue?.creatorType;
  const read = useCallback(() => mayDeleteIssue(scope, { creatorId, creatorType }), [scope, creatorId, creatorType]);
  const permission = useRead(read, 30_000, invalidation, undefined, !!issue);
  const [review, setReview] = useState<Issue>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<object | undefined>(undefined);
  const allowed = !!issue && !!permission.data && !permission.error;
  useLayoutEffect(() => {
    if (!allowed) setReview(undefined);
  }, [allowed]);
  useLayoutEffect(() => () => {
    if (task.current) {
      task.current = undefined;
      onBusy(false);
    }
  }, [scope, issueId, onBusy]);

  async function submit(mode: 'confirm' | 'check') {
    if (task.current || disabled || AppState.currentState !== 'active') return;
    const reviewed = mode === 'confirm' ? review : undefined;
    if (mode === 'confirm' ? !reviewed || !allowed || pending : !pending) return;
    const operation = {};
    const current = () => task.current === operation;
    task.current = operation;
    setBusy(true);
    onBusy(true);
    setNotice('');
    try {
      const result = reviewed ?
        await deleteReviewedIssue(scope, reviewed, () => current() && AppState.currentState === 'active') :
        await checkIssueDeletion(scope, issueId);
      if (!current()) return;
      setReview(undefined);
      if (result === 'deleted' || result === 'unavailable') {
        onClosed(issueId, result);
      } else {
        setPending(result === 'uncertain');
        setNotice(result === 'uncertain' ? '未收到删除回执，暂时无法核对。' : '未收到删除回执。议题仍可访问，请重新核对后决定是否删除。');
        if (result === 'present') onChanged();
      }
    } catch (error) {
      if (!current()) return;
      setReview(undefined);
      if (error instanceof AuthError && error.kind === 'missing') {
        onClosed(issueId, 'unavailable');
      } else {
        setNotice(writeErrorMessage(error));
        if (error instanceof AuthError && error.kind === 'forbidden') permission.revoke('forbidden');
        onChanged();
      }
    } finally {
      if (current()) {
        task.current = undefined;
        onBusy(false);
        setBusy(false);
      }
    }
  }

  if (!allowed && !pending && !notice && !busy) return null;
  return <View style={styles.detailSection}>
    <WriteNotice text={notice} />
    {pending ? <Button title="核对删除结果" secondary disabled={busy || disabled} onPress={() => void submit('check')} /> :
      allowed && (review ? <View style={styles.confirmation}>
        <Text accessibilityRole="header" style={styles.label}>永久删除此议题？</Text>
        <Text style={styles.body}>{review.identifier} · {review.title}</Text>
        <Text style={styles.body}>议题与所属附件将永久删除，关联任务会被取消。子议题将解除关联。</Text>
        <View style={styles.actions}>
          <Button title="取消删除" secondary disabled={busy} onPress={() => setReview(undefined)} />
          <Button title="确认永久删除" danger disabled={busy || disabled} onPress={() => void submit('confirm')} />
        </View>
      </View> : <Button title="删除议题" danger icon={Trash2} disabled={busy || disabled}
        onPress={() => { setNotice(''); setReview(issue); }} />)}
  </View>;
}
