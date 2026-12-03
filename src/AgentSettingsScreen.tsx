import { useCallback, useContext, useMemo, useState } from 'react';
import { View } from 'react-native';
import Plus from 'lucide-react-native/icons/plus';
import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import {
  canCreateAgent,
  readAgentSettings,
  type AgentSettings,
  type AgentSettingsScope,
} from './agentSettings';
import { AgentSettingsEditor, agentFormFields, type CatalogRefresh } from './AgentSettingsEditor';
import { AgentBuilderScreen } from './AgentBuilderScreen';
import { AgentManagementEntry } from './AgentManagementPanel';
import type { BuilderDraft } from './agentBuilderProtocol';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { dispatchKey } from './dispatch';
import type { SessionStorage } from './session';
import { useForegroundRead } from './useForegroundRead';
type Props = {
  scope: AgentSettingsScope;
  origin: string;
  storageFor: (key: string) => SessionStorage;
  invalidation: number;
  agentId?: string;
  refreshCatalog: CatalogRefresh;
  onCreated: (id: string) => void;
};
export function AgentCreateEntry({
  scope,
  invalidation,
  onPress,
}: {
  scope: AgentSettingsScope;
  invalidation: number;
  onPress: () => void;
}) {
  const read = useCallback(() => canCreateAgent(scope), [scope]);
  const permissions = useForegroundRead(read, 20_000, invalidation);
  if (!permissions.data || permissions.error) return null;
  return <Button title="新建智能体" icon={Plus} secondary onPress={onPress} />;
}

export function AgentSettingsScreen({
  scope,
  agentId,
  origin,
  storageFor,
  invalidation,
  refreshCatalog,
  onCreated,
}: Props) {
  const { styles } = useContext(ThemeContext);
  const [builder, setBuilder] = useState<{ key: string; runtimeId: string; draft: BuilderDraft }>();
  const scopeKey = JSON.stringify([origin, scope.workspace.id, scope.userId]);
  const read = useCallback(async () => {
    if (agentId) {
      const agent = await readAgentSettings(scope, agentId);
      const revision = await digestStringAsync(
        CryptoDigestAlgorithm.SHA256,
        JSON.stringify([agent.updatedAt, ...agentFormFields.map((key) => agent[key])]),
      );
      return { agent, revision, canEdit: agent.canEdit && !agent.archived };
    }
    return { agent: undefined, revision: '', canEdit: await canCreateAgent(scope) };
  }, [scope, agentId]);
  const access = useForegroundRead(read, 20_000, invalidation);
  const data = access.error ? undefined : access.data;
  const context = useMemo(() => ({ ...scope, origin, storageFor }), [scope, origin, storageFor]);
  const attempt = useMemo(() => {
    const key = 'agent.create.' + dispatchKey(origin, scope.userId, scope.workspace.id, 'agent');
    return { key, storage: storageFor(key) };
  }, [origin, scope.userId, scope.workspace.id, storageFor]);
  const denied = useCallback(() => {
    access.revoke('forbidden');
    void access.refresh();
  }, [access.revoke, access.refresh]);
  return (
    <View style={styles.form}>
      <ReadStatus
        {...access}
        updated={data ? access.updated : 0}
        label="智能体配置"
        onRefresh={() => void access.refresh()}
      />
      {data?.agent && (
        <View style={styles.detailSummary}>
          <Text accessibilityRole="header" style={styles.detailTitle}>
            {data.agent.name}
          </Text>
          <Text style={styles.rowCaption}>
            {data.agent.ownerId === scope.userId ? '所有者' : data.canEdit ? '工作区管理员' : '只读'}
            {data.agent.archived ? ' · 已归档' : ''}
          </Text>
          <InvocationScope agent={data.agent} />
          <AgentManagementEntry key={scopeKey+data.agent.id} scope={scope} id={data.agent.id} invalidation={invalidation}
            onChanged={async () => { await Promise.all([access.refresh(),refreshCatalog()]); }} />
        </View>
      )}
      {data &&
        (data.canEdit ? (
          !agentId && builder?.key === scopeKey ? <AgentBuilderScreen key={scopeKey} scope={context} invalidation={invalidation}
            seed={builder} onBack={() => setBuilder(undefined)} onCreated={id => { void refreshCatalog(); onCreated(id); }} /> :
          <AgentSettingsEditor
            key={JSON.stringify([origin, scope.workspace.id, scope.userId, agentId])}
            scope={context}
            base={data.agent}
            revision={data.revision}
            attempt={attempt}
            invalidation={invalidation}
            refresh={access.refresh}
            refreshCatalog={refreshCatalog}
            onCreated={onCreated}
            onBuilder={!agentId ? seed => setBuilder({ ...seed, key: scopeKey }) : undefined}
            denied={denied}
          />
        ) : data.agent ? (
          <AgentReadOnly agent={data.agent} />
        ) : (
          <Text style={styles.body}>当前工作区角色没有创建智能体的权限。</Text>
        ))}
    </View>
  );
}

function InvocationScope({ agent }: { agent: AgentSettings }) {
  const { styles } = useContext(ThemeContext);
  const targets = agent.invocationTargets;
  const people = targets.filter((t) => t.type === 'member').length,
    teams = targets.filter((t) => t.type === 'team').length;
  const targetLabels = [
    people ? '指定成员 ' + people + ' 人' : '',
    teams ? '指定团队 ' + teams + ' 个' : '',
  ].filter(Boolean);
  const summary =
    agent.permissionMode === 'private'
      ? '仅所有者'
      : targets.some((t) => t.type === 'workspace')
        ? '整个工作区'
        : targetLabels.join('、') || '未指定其他调用者';
  return <Text style={styles.rowCaption}>调用范围 · {summary}</Text>;
}

function AgentReadOnly({ agent }: { agent: AgentSettings }) {
  const { styles } = useContext(ThemeContext);
  return (
    <View style={styles.form}>
      {(
        [
          ['描述', agent.description],
          ['工作指令', agent.instructions],
          ['模型', agent.model || '沿用运行环境默认模型'],
          ['思考深度', agent.thinkingLevel || '使用模型默认深度'],
          ['并发任务上限', String(agent.maxConcurrentTasks)],
          ['运行设备', agent.runtimeId || '未绑定'],
        ] as const
      ).map(([label, value]) => (
        <View style={styles.field} key={label}>
          <Text style={styles.label}>{label}</Text>
          <Text selectable style={styles.body}>
            {value || '未设置'}
          </Text>
        </View>
      ))}
      {!!agent.systemInstructions && (
        <View style={styles.field}>
          <Text style={styles.label}>系统指令</Text>
          <Text selectable style={styles.body}>
            {agent.systemInstructions}
          </Text>
        </View>
      )}
    </View>
  );
}
