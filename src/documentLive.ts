import { collabAddress, docTicket, type DocScope } from './documents.ts';

export type LiveState = 'connecting' | 'live' | 'offline' | 'disabled';
type Callbacks = { status: (value: LiveState) => void; updated: () => void; peers: (names: string[]) => void;
  denied: () => void };

export function joinDocumentLive(scope: DocScope, origin: string, docId: string, userId: string, callbacks: Callbacks) {
  let live = true;
  let generation = 0;
  let dispose: (() => void) | undefined;
  let restart: ReturnType<typeof setTimeout> | undefined;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    if (live && !refresh) refresh = setTimeout(() => { refresh = undefined; if (live) callbacks.updated(); }, 350);
  };
  async function connect() {
    const epoch = ++generation;
    const active = () => live && epoch === generation;
    callbacks.status('connecting');
    try {
      let seed = await docTicket(scope, docId);
      if (!active()) return;
      if (!seed) { callbacks.status('disabled'); return; }
      const [{ HocuspocusProvider }, Y] = await Promise.all([import('@hocuspocus/provider'), import('yjs')]);
      if (!active()) return;
      const doc = new Y.Doc();
      const provider = new HocuspocusProvider({
        url: collabAddress(origin), document: doc, name: seed.document,
        token: async () => {
          const next = seed ?? await docTicket(scope, docId);
          seed = null;
          if (!active() || !next) throw new Error('Document session closed');
          const epoch = doc.getMap('meta').get('epoch');
          return JSON.stringify({ ticket: next.token, ...(typeof epoch === 'string' && { epoch }) });
        },
        onSynced: ({ state }) => { if (active() && state) { callbacks.status('live'); changed(); } },
        onDisconnect: () => { if (active()) { callbacks.status('offline'); callbacks.peers([]); } },
        onAuthenticationFailed: () => {
          if (!active()) return;
          callbacks.status('offline'); callbacks.peers([]); callbacks.denied();
        },
        onClose: ({ event }) => {
          if (!active() || !(event.code === 4409 || ['document-reset', 'reauthenticate'].includes(event.reason))) return;
          ++generation;
          restart = setTimeout(() => { dispose?.(); dispose = undefined; if (live) void connect(); }, 200);
        },
        onAwarenessChange: ({ states }) => {
          if (!active()) return;
          const names = new Map<string, string>();
          for (const state of states) {
            const person = state.user;
            if (typeof person?.id === 'string' && person.id !== userId && typeof person.name === 'string') {
              names.set(person.id, person.name);
            }
          }
          callbacks.peers([...names.values()]);
        },
      });
      provider.setAwarenessField('user', { id: userId, name: userId, kind: 'member', color: '#477898' });
      doc.on('update', changed);
      dispose = () => { doc.off('update', changed); provider.destroy(); doc.destroy(); };
    } catch {
      if (active()) { callbacks.status('offline'); callbacks.denied(); }
    }
  }
  void connect();
  return () => { live = false; ++generation; clearTimeout(restart); clearTimeout(refresh); dispose?.(); };
}
