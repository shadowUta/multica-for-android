import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { AuthError } from './auth';
import { Text, ThemeContext } from './controls';

export function writeErrorMessage(error: unknown) {
  if (error instanceof AuthError) {
    if (error.kind === 'forbidden' || error.kind === 'signedOut') return '当前账号没有执行此操作的权限。';
    if (error.kind === 'missing') return '此项目已移除，或服务未开放这个功能。';
    if (error.kind === 'conflict') return '内容已经更新。请核对最新内容后再提交。';
    if (error.kind === 'request') return '服务未接受这些内容，请检查后重试。';
    if (error.kind === 'rateLimit') return '操作过于频繁，请稍后再试。';
  }
  return '暂时无法确认结果，请刷新核对后再操作。';
}

export function useWorkspaceWrite(scope: string) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const epoch = useRef(0);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = false;
    setBusy(false);
    setNotice('');
    return () => { epoch.current++; };
  }, [scope]);
  async function run(action: (isCurrent: () => boolean) => Promise<string>, refresh?: () => Promise<unknown>) {
    if (active.current) return;
    const current = epoch.current;
    active.current = true;
    setBusy(true);
    setNotice('');
    try {
      const message = await action(() => current === epoch.current);
      if (current === epoch.current) setNotice(message);
    } catch (error) {
      if (current === epoch.current) setNotice(writeErrorMessage(error));
    } finally {
      if (current === epoch.current) {
        try { await refresh?.(); }
        catch { /* The read view reports its own refresh error. Keep the write receipt. */ }
        finally {
          if (current === epoch.current) { active.current = false; setBusy(false); }
        }
      }
    }
  }
  return { busy, notice, run, clearNotice: () => setNotice('') };
}

export function WriteNotice({ text }: { text: string }) {
  const { styles } = useContext(ThemeContext);
  return text ? <Text style={styles.body} accessibilityLiveRegion="polite">{text}</Text> : null;
}
