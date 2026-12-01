import { useCallback, useContext, useEffect, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { AuthError, object } from './auth';
import { ConfirmAction, Field, useAdminAction, type PanelProps } from './AdminForm';
import { Button, ReadStatus, Text, ThemeContext } from './controls';
import { useRead } from './useRead';
import { adminRequest, codeConnections, githubInstallUrl, isAdmin, vcsSecret, workspaceRoute } from './administrationApi';
import { rows, requiredString } from './workspaces';
import { WriteNotice } from './WorkspaceWrite';

export function CodeIntegrations(props: PanelProps) {
  return <><CodeProvider {...props} kind="github" /><CodeProvider {...props} kind="vcs" /></>;
}

function CodeProvider(props: PanelProps & { kind: 'github' | 'vcs' }) {
  const { workspace, connection, userId, invalidation, kind, role } = props;
  const { styles } = useContext(ThemeContext);
  const git = kind === 'github';
  const read = useRead(useCallback(() => codeConnections({ workspace, connection, userId }, kind), [workspace, connection, userId, kind]), 45_000, invalidation);
  const state = !read.error && read.data;
  const canManage = !!state && isAdmin(role) && state.manage;
  const routes = workspaceRoute(props) + (git ? '/github/installations' : '/vcs/connections');
  const [provider, pickProvider] = useState('gitlab');
  const [instance, setInstance] = useState('');
  const [token, setToken] = useState('');
  const [oneTime, reveal] = useState<ReturnType<typeof vcsSecret>>();
  const [browse, setBrowse] = useState('');
  const [page, setPage] = useState(1);
  const [connecting, setConnecting] = useState(false);
  const action = useAdminAction(props, kind);
  useEffect(() => {
    const clear = () => { setToken(''); reveal(undefined); };
    const sub = AppState.addEventListener('change', value => { if (value !== 'active') clear(); });
    if (!canManage) clear();
    return () => sub.remove();
  }, [canManage]);
  const repositories = useRead(useCallback(async () => {
    const result = object(await connection.request(routes + '/' + browse + '/repositories?page=' + page, 'GET', workspace.slug));
    const next = result.next_page;
    if (next != null && (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= page)) throw new AuthError('protocol');
    return { next, items: rows(result.repositories).map(r => ({ name: requiredString(r.full_name), private: r.private === true })) };
  }, [browse, page, routes, connection, workspace.slug]), 60_000, invalidation, undefined,
  !!(browse && canManage && state && state.repositories && state.entries.some(e => e.id === browse)));
  async function manage(op: 'connect' | 'disconnect' | 'rotate', id?: string) {
    await action.run(async (live, actor) => {
      if (!isAdmin(actor)) throw new AuthError('forbidden');
      const current = await codeConnections(props, kind);
      if (!live() || !current.manage || !current.available || (id && !current.entries.some(e => e.id === id))) throw new AuthError('forbidden');
      if (op === 'disconnect') {
        await adminRequest(props, routes + '/' + id, 'DELETE');
        if (live()) { setBrowse(''); reveal(undefined); }
        return '连接已断开。';
      }
      if (!current.configured) throw new AuthError('missing');
      if (git) {
        const url = await githubInstallUrl(props);
        if (!live()) throw new AuthError('sessionChange');
        await Linking.openURL(url);
        return '请在 GitHub 完成授权，返回后刷新连接。';
      }
      let response: unknown;
      if (op === 'rotate') response = await adminRequest(props, routes + '/' + id + '/rotate-webhook','POST');
      else {
        let url: URL;
        try { url = new URL(instance.trim()); } catch { throw new AuthError('request'); }
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || !token.trim()) throw new AuthError('request');
        const accessToken = token.trim();
        setToken('');
        response = await adminRequest(props, routes, 'POST', { provider, instance_url: url.href.replace(/\/$/, ''), access_token: accessToken });
      }
      const setup = vcsSecret(props, response, id);
      if (live() && AppState.currentState === 'active') { setConnecting(false); reveal(setup); }
      return op === 'rotate' ? 'Webhook 密钥已轮换。' : '代码服务已连接。';
    }, read.refresh);
  }
  return <View style={styles.detailSection}>
    <Text accessibilityRole="header" style={styles.rowTitle}>{git ? 'GitHub App' : 'GitLab、Gitea 与 Forgejo'}</Text>
    <ReadStatus {...read} label="代码托管连接" onRefresh={() => void read.refresh()} />
    {state && <>{!state.available ? <Text style={styles.body}>此部署未启用这些提供商。</Text> : <>
      {state.entries.length === 0 && <Text style={styles.body}>暂无连接。</Text>}
      {!state.configured && <Text style={styles.rowCaption}>此服务尚未配置连接凭据。</Text>}
      {state.entries.map(item => <View style={styles.field} key={item.id}>
        <Text style={styles.rowTitle}>{item.provider} · {item.account}</Text>
        {!!item.instance && <Text style={styles.body}>{item.instance}</Text>}
        {canManage && <>{git && state.repositories && <Button title="查看授权仓库" secondary onPress={() => { setBrowse(item.id); setPage(1); }} />}
          {!git && state.configured && <ConfirmAction title="轮换 Webhook 密钥" prompt="原密钥将失效。需在代码服务中配置新密钥。" disabled={action.busy} run={() => void manage('rotate',item.id)} />}
          <ConfirmAction title="断开连接" prompt={'断开与 ' + item.account + ' 的代码集成？'} disabled={action.busy} run={() => void manage('disconnect',item.id)} /></>}
      </View>)}
      {browse && canManage && state.entries.some(e => e.id === browse) && <View style={styles.field}>
        <ReadStatus {...repositories} label="授权仓库" onRefresh={() => void repositories.refresh()} />
        {repositories.data?.items.map(r => <Text key={r.name} style={styles.body}>{r.name}{r.private ? ' · 私有' : ''}</Text>)}
        {page > 1 && <Button title="上一页仓库" secondary onPress={() => setPage(n => n-1)} />}
        {typeof repositories.data?.next === 'number' && <Button title="下一页仓库" secondary onPress={() => setPage(repositories.data!.next as number)} />}
      </View>}
      {canManage && state.configured && (git
        ? <Button title="在 GitHub 授权安装" disabled={action.busy} onPress={() => void manage('connect')} />
        : !connecting ? <Button title="连接代码服务" disabled={action.busy} onPress={() => setConnecting(true)} />
        : <><View style={styles.actions}>{['gitlab','gitea','forgejo'].map(p => <Button title={(p === provider ? '已选 · ' : '') + p} key={p} secondary onPress={() => pickProvider(p)} />)}</View>
          <Field label="代码服务地址" value={instance} set={setInstance} /><Field label="访问令牌" value={token} set={setToken} secret />
          <Button title="确认连接" disabled={!instance.trim() || !token.trim() || action.busy} onPress={() => void manage('connect')} />
          <Button title="取消连接" secondary disabled={action.busy} onPress={() => { setToken(''); setConnecting(false); }} /></>)}
      {canManage && oneTime && <View style={styles.field}><Text style={styles.label}>Webhook 设置</Text>
        <Text style={styles.body} selectable>{oneTime.endpoint}</Text><Text style={styles.rowCaption}>将本次显示的密钥填写到代码服务中。</Text>
        <Text style={styles.body} selectable>{oneTime.secret}</Text><Button title="完成密钥设置" secondary onPress={() => reveal(undefined)} /></View>}
    </>}</>}
    <WriteNotice text={action.notice} />
  </View>;
}
