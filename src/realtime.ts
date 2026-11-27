import { useEffect } from 'react';
import { AppState } from 'react-native';
import { httpsOrigin } from './auth';
import type { WorkspaceConnection } from './workspaces';
import config from '../app.json';

export function useWorkspaceRealtime(
  connection: WorkspaceConnection, origin: string, slug: string, onInvalidate: () => void,
) {
  useEffect(() => {
    if (!slug) return;
    const url = httpsOrigin(origin).replace(/^https:/, 'wss:') +
      '/ws?workspace_slug=' + encodeURIComponent(slug) +
      '&client_platform=mobile&client_os=android&client_version=' + encodeURIComponent(config.expo.version);
    let socket: WebSocket | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let invalidate: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let foreground = AppState.currentState === 'active';

    function scheduleRead() {
      if (!foreground || invalidate !== undefined) return;
      invalidate = setTimeout(() => {
        invalidate = undefined;
        if (foreground) onInvalidate();
      }, 1_500);
    }

    function close() {
      clearTimeout(reconnect);
      clearTimeout(watchdog);
      clearInterval(heartbeat);
      if (!socket) return;
      const previous = socket;
      socket = undefined;
      previous.onopen = previous.onmessage = previous.onerror = previous.onclose = null;
      previous.close();
    }

    function lost() {
      close();
      if (!foreground) return;
      scheduleRead();
      const ceiling = Math.min(30_000, 1_000 * 2 ** Math.min(attempts++, 5));
      reconnect = setTimeout(open, 400 + Math.random() * ceiling);
    }

    function open() {
      if (!foreground || socket) return;
      let current: WebSocket;
      try {
        current = new WebSocket(url);
      } catch {
        lost();
        return;
      }
      socket = current;
      let authenticated = false;
      watchdog = setTimeout(lost, 12_000);
      current.onopen = () => {
        if (socket !== current) return;
        try {
          connection.authenticateSocket((frame) => current.send(frame));
        } catch {
          lost();
        }
      };
      current.onerror = current.onclose = () => { if (socket === current) lost(); };
      current.onmessage = ({ data }) => {
        if (socket !== current || typeof data !== 'string') return;
        let type: unknown;
        try {
          type = JSON.parse(data)?.type;
        } catch {
          return;
        }
        if (!authenticated && type === 'auth_ack') {
          authenticated = true;
          attempts = 0;
          clearTimeout(watchdog);
          scheduleRead();
          heartbeat = setInterval(() => {
            try {
              current.send('{"type":"ping"}');
              watchdog = setTimeout(lost, 10_000);
            } catch {
              lost();
            }
          }, 25_000);
        } else if (authenticated && type === 'pong') {
          clearTimeout(watchdog);
        } else if (authenticated && typeof type === 'string' &&
            /^(issue:|agent:|task:|member:|workspace:|inbox:|chat:|daemon:register$)/.test(type)) {
          // Frames are refresh hints. The authenticated HTTP endpoints own all displayed state.
          scheduleRead();
        }
      };
    }

    open();
    const subscription = AppState.addEventListener('change', (state) => {
      foreground = state === 'active';
      if (foreground) {
        scheduleRead();
        open();
      } else {
        close();
      }
    });
    return () => {
      foreground = false;
      close();
      clearTimeout(invalidate);
      subscription.remove();
    };
  }, [connection, origin, slug, onInvalidate]);
}
