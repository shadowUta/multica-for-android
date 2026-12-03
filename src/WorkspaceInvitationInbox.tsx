import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { AuthError } from './auth';
import { Button, EmptyState, ReadStatus, Text, ThemeContext } from './controls';
import { roleNames } from './administrationApi';
import { listReceivedInvitations, readReceivedInvitation, respondToInvitation,
  type InvitationDecision, type ReceivedInvitation } from './receivedInvitations';
import { useRead } from './useRead';
import type { WorkspaceConnection } from './workspaces';
import { useWorkspaceWrite, writeErrorMessage, WriteNotice } from './WorkspaceWrite';

type Props = {
  connection: WorkspaceConnection;
  userId: string;
  email?: string;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  openAccepted: (id: string, current: () => boolean) => Promise<boolean>;
};
type ResponseCheck = { invitation: ReceivedInvitation; decision: InvitationDecision };

export function WorkspaceInvitationInbox({ connection, userId, email, onBack, onBusy, openAccepted }: Props) {
  const { styles } = useContext(ThemeContext);
  const account = useMemo(() => ({ id: userId, email }), [userId, email]);
  const load = useCallback(() => listReceivedInvitations(connection, account), [connection, account]);
  const inbox = useRead(load, 30_000);
  const action = useWorkspaceWrite(userId);
  const [confirmDecline, setConfirmDecline] = useState('');
  const [check, setCheck] = useState<ResponseCheck>();
  useEffect(() => {
    onBusy(action.busy);
    return () => onBusy(false);
  }, [action.busy, onBusy]);

  function handle(response: ResponseCheck, readOnly = false) {
    void action.run(async current => {
      const { invitation, decision } = response;
      setConfirmDecline('');
      setCheck(response);
      let accepted = false;
      let refusal: string | undefined;
      if (!readOnly) {
        try {
          await respondToInvitation(connection, account, invitation, decision);
          accepted = decision === 'accept';
        } catch (error) {
          if (error instanceof AuthError && !['network', 'server', 'protocol'].includes(error.kind)) {
            refusal = writeErrorMessage(error);
          }
        }
      }
      if (!current()) return '';
      if (!accepted) {
        try {
          // A decline can return 204 when a different device has already accepted this invitation.
          const receipt = await readReceivedInvitation(connection, account, invitation);
          if (!current()) return '';
          if (receipt.status !== 'accepted' || decision === 'decline') {
            setCheck(undefined);
            switch (receipt.status) {
              case 'declined': return '已拒绝「' + invitation.workspaceName + '」的邀请。';
              case 'accepted': return '该邀请已接受，可从工作区列表进入。';
              case 'revoked': return '邀请人已撤回这份邀请。';
              case 'expired': return '这份邀请已过期，请联系邀请人重新发送。';
              case 'pending': return Date.parse(receipt.expiresAt) <= Date.now()
                ? '这份邀请已过期，请联系邀请人重新发送。'
                : refusal || '服务端显示邀请仍待处理。';
            }
          }
        } catch (error) {
          if (!current()) return '';
          if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
            setCheck(undefined);
            return '当前账号已无法查看这份邀请，邀请可能已撤回。';
          }
          return '暂时无法读取邀请结果。恢复连接后可核对结果。';
        }
      }
      const opened = await openAccepted(invitation.workspaceId, current);
      if (opened || !current()) return '';
      return '邀请已接受，暂时无法打开工作区。请核对结果以重新读取工作区列表。';
    }, inbox.refresh);
  }

  return (
    <ScrollView style={styles.workspaceFrame} contentContainerStyle={[styles.paneContent, styles.widePane, styles.form]}>
      <View style={styles.actions}><Button secondary title="返回" disabled={action.busy} onPress={onBack} /></View>
      <ReadStatus {...inbox} label="工作区邀请" onRefresh={() => void inbox.refresh()} />
      <WriteNotice text={action.notice} />
      {check && !action.busy && <Button title={'核对「' + check.invitation.workspaceName + '」的结果'} onPress={() => handle(check, true)} />}
      {!inbox.error && inbox.data?.length === 0 && <EmptyState>没有待处理的工作区邀请。</EmptyState>}
      {inbox.data?.map(invitation => {
        const name = invitation.workspaceName;
        const disabled = action.busy || !!inbox.error || check?.invitation.id === invitation.id;
        return (
          <View key={invitation.id} style={styles.field}>
            <Text accessibilityRole="header" style={styles.rowTitle}>{name}</Text>
            <Text style={styles.body}>{invitation.inviter ? invitation.inviter + ' 邀请你加入' : '你收到了一份邀请'} · {roleNames[invitation.role]}</Text>
            {invitation.role === 'guest' && <Text style={styles.rowCaption}>加入后可访问受邀项目。</Text>}
            <Text style={styles.rowCaption}>有效期至 {new Date(invitation.expiresAt).toLocaleString()}</Text>
            {confirmDecline === invitation.id ? <>
              <Text style={styles.body}>拒绝后，如需加入，请联系工作区成员重新邀请。</Text>
              <View style={styles.actions}>
                <Button secondary title="返回" accessibilityLabel="取消拒绝" disabled={disabled} onPress={() => setConfirmDecline('')} />
                <Button danger title="确认拒绝" accessibilityLabel={'确认拒绝「' + name + '」的邀请'} disabled={disabled}
                  onPress={() => handle({ invitation, decision: 'decline' })} />
              </View>
            </> : <View style={styles.actions}>
              <Button title="接受并进入" accessibilityLabel={'接受并进入「' + name + '」'} disabled={disabled}
                onPress={() => handle({ invitation, decision: 'accept' })} />
              <Button danger secondary title="拒绝" accessibilityLabel={'拒绝「' + name + '」的邀请'} disabled={disabled}
                onPress={() => setConfirmDecline(invitation.id)} />
            </View>}
          </View>
        );
      })}
    </ScrollView>
  );
}
