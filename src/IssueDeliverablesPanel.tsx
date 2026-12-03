import { useCallback, useContext, useState } from 'react';
import { View } from 'react-native';
import { AttachmentActions } from './AttachmentActions';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import type { CollaborationScope } from './issueCollaboration';
import {
  latestDeliverableLink,
  readDeliverables,
  verifyDeliverable,
  type Deliverable,
  type FileVersion,
} from './issueDeliverables';
import { readableDate } from './workflowDisplay';
import { useForegroundRead } from './useForegroundRead';
import { useWorkspaceWrite, WriteNotice } from './WorkspaceWrite';
type Props = {
  scope: CollaborationScope;
  origin: string;
  identifier: string;
  invalidation: number;
  fontScale?: number;
  locate: (id: string) => void;
};
export function IssueDeliverablesPanel(props: Props) {
  const [open, setOpen] = useState(false);
  const { styles } = useContext(ThemeContext);
  return (
    <View style={styles.field}>
      <Button
        secondary
        title={open ? '收起交付文件' : '交付文件'}
        expanded={open}
        onPress={() => setOpen(!open)}
      />
      {open && <FileList {...props} />}
    </View>
  );
}
function FileList(props: Props) {
  const { scope, invalidation } = props;
  const { styles } = useContext(ThemeContext);
  const { connection, workspace, issueId, projectId, userId } = scope;
  const read = useCallback(
    () => readDeliverables({ connection, workspace, issueId, projectId, userId }),
    [connection, workspace, issueId, projectId, userId]
  );
  const snapshot = useForegroundRead(read, 20_000, invalidation);
  return (
    <View style={styles.form}>
      <ReadStatus {...snapshot} label="交付文件" onRefresh={() => void snapshot.refresh()} />
      {snapshot.data && !snapshot.data.length && <Text style={styles.body}>讨论中还没有交付文件。</Text>}
      <View
        accessibilityElementsHidden={!snapshot.data}
        importantForAccessibility={snapshot.data ? 'auto' : 'no-hide-descendants'}
        style={!snapshot.data && { display: 'none' }}
      >
        {snapshot.retained?.map((group) => (
          <VersionCard key={group.key} {...props} group={group} refresh={snapshot.refresh} />
        ))}
      </View>
    </View>
  );
}
function VersionCard({
  scope,
  origin,
  identifier,
  group,
  fontScale,
  locate,
  refresh,
}: Props & { group: Deliverable; refresh: () => Promise<unknown> }) {
  const { styles } = useContext(ThemeContext);
  const [version, setVersion] = useState('');
  const [history, setHistory] = useState(false);
  const action = useWorkspaceWrite(group.key);
  const file = group.versions.find((v) => v.id === version) ?? group.latest;
  const number = (v: FileVersion) => group.versions.findIndex((f) => f.id === v.id) + 1;
  const verify = () => verifyDeliverable(scope, group.key, file).then(() => {});
  return (
    <View style={styles.form}>
      <Text style={styles.label}>
        第 {number(file)} 版 / 共 {group.versions.length} 版
      </Text>
      <Text style={styles.rowCaption}>
        {readableDate(file.created)} ·{' '}
        {file.actorName ||
          (file.actor === scope.userId ? '你' : file.actorType === 'agent' ? '智能体' : '工作区成员')}
      </Text>
      <AttachmentActions
        file={file}
        connection={scope.connection}
        workspace={scope.workspace}
        verify={verify}
        fontScale={fontScale}
        onAccessLost={() => void refresh()}
      />
      <View style={styles.actions}>
        {group.versions.length > 1 && (
          <Button
            secondary
            expanded={history}
            title={history ? '收起历史版本' : '历史版本'}
            onPress={() => setHistory(!history)}
          />
        )}
        <Button
          secondary
          title="查看来源评论"
          disabled={action.busy}
          onPress={() =>
            void action.run(async (live) => {
              await verify();
              if (live()) locate(file.comment);
              return '';
            }, refresh)
          }
        />
        <Button
          secondary
          title="复制最新版链接"
          disabled={action.busy}
          onPress={() =>
            void action.run(async (live) => {
              await verify();
              if (!live()) return '';
              const link = latestDeliverableLink(origin, scope.workspace.slug, identifier, file.name);
              const { requireNativeModule } = await import('expo');
              if (!live()) return '';
              await requireNativeModule<{ copy: (text: string) => Promise<void> }>(
                'MulticaSensitiveClipboard'
              ).copy(link);
              return '已复制最新版文件链接。';
            }, refresh)
          }
        />
      </View>
      {history &&
        group.versions
          .slice()
          .reverse()
          .map((v) => (
            <Button
              key={v.id}
              title={'第 ' + number(v) + ' 版 · ' + readableDate(v.created)}
              secondary={file.id !== v.id}
              onPress={() => {
                setVersion(v.id === group.latest.id ? '' : v.id);
                setHistory(false);
              }}
            />
          ))}
      <WriteNotice text={action.notice} />
    </View>
  );
}
