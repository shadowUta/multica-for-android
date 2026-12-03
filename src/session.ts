import { AuthError, httpsOrigin, readToken, type Api, type Method, type PickedAttachment, type SkillConflictStrategy, type StagedAttachment, type User } from './auth.ts';
import { allowsAttachmentUpload, type AttachmentTarget } from './attachmentPolicy.ts';
import type { WorkspaceScope } from './workspaces.ts';

type StoredSession = { origin: string; token?: never; userId?: never } |
  { origin: string; token: string; userId: string };
export type SessionStorage = {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
};
type State = {
  phase: 'loading' | 'setup' | 'login' | 'recovery' | 'account';
  busy: boolean;
  origin: string;
  user?: User;
  notice?: AuthError['kind'];
};

export class PreviewSession {
  private current: State = { phase: 'loading', busy: false, origin: '' };
  private saved: StoredSession | undefined;
  private generation = 0;
  private rejectedToken?: string;
  private nextRefresh = 0;
  private readonly listeners = new Set<() => void>();

  private readonly api: Api;
  private readonly storage: SessionStorage;

  constructor(api: Api, storage: SessionStorage) {
    this.api = api;
    this.storage = storage;
  }

  snapshot = () => this.current;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(changes: Partial<State>) {
    if (changes.phase && changes.phase !== this.current.phase) this.generation += 1;
    this.current = { ...this.current, ...changes };
    for (const listener of this.listeners) listener();
  }

  // Storage commits and network actions share a lock. A service switch or
  // logout can never race a token rotation or reuse an earlier service's token.
  private async run(action: () => Promise<void>): Promise<boolean> {
    if (this.current.busy) return false;
    this.update({ busy: true, notice: undefined });
    try {
      await action();
      return true;
    } catch (error) {
      this.update({ notice: error instanceof AuthError ? error.kind : 'storage' });
      return false;
    } finally {
      try {
        if (this.rejectedToken && this.saved?.token === this.rejectedToken && this.current.phase === 'account') {
          await this.forgetToken('signedOut');
        }
      } catch {
        this.update({ notice: 'sessionChange' });
      } finally {
        this.rejectedToken = undefined;
        this.update({ busy: false });
      }
    }
  }

  private async save(session: StoredSession) {
    await this.storage.write(JSON.stringify(session));
    this.saved = session;
  }

  private async saveWithoutToken(origin: string) {
    try {
      await this.save({ origin });
    } catch {
      throw new AuthError('sessionChange');
    }
  }

  private async forgetToken(notice?: State['notice']) {
    const origin = this.saved?.origin;
    if (!origin) return;
    if (notice) this.update({ phase: 'recovery', user: undefined });
    await this.saveWithoutToken(origin);
    this.update({ phase: 'login', user: undefined, notice });
  }

  private async confirmSession() {
    const session = this.saved;
    if (!session?.token) {
      this.update({ phase: session ? 'login' : 'setup' });
      return;
    }
    this.update({ phase: 'recovery', user: undefined });
    try {
      const user = await this.api.me(session.origin, session.token);
      if (user.id !== session.userId) {
        await this.forgetToken('protocol');
        return;
      }
      this.nextRefresh = 0;
      this.update({ phase: 'account', user });
    } catch (error) {
      if (!(error instanceof AuthError) || error.kind !== 'signedOut') throw error;
      await this.forgetToken('signedOut');
    }
  }

  workspaceConnection() {
    const generation = this.generation;
    const currentSession = () => {
      const session = this.saved;
      if (this.current.phase !== 'account' || generation !== this.generation ||
          !session?.token || session.token === this.rejectedToken) throw new AuthError('signedOut');
      return session;
    };
    const withSession = async <T>(action: (session: ReturnType<typeof currentSession>) => Promise<T>) => {
      const session = currentSession();
      try {
        const result = await action(session);
        currentSession();
        return result;
      } catch (error) {
        if (error instanceof AuthError && error.kind === 'signedOut' &&
            generation === this.generation && this.saved?.token === session.token) {
          this.rejectedToken = session.token;
          if (!this.current.busy) await this.run(async () => {});
        }
        throw error;
      }
    };
    return {
      importSkillArchive: (workspace: WorkspaceScope, file: PickedAttachment, strategy: SkillConflictStrategy, signal: AbortSignal) =>
        withSession(({origin,token}) => this.api.importSkillArchive(origin,token,workspace,file,strategy,signal)),
      uploadPluginBundle: (workspace:WorkspaceScope,file:PickedAttachment,signal:AbortSignal) =>
        withSession(({origin,token})=>this.api.uploadPluginBundle(origin,token,workspace,file,signal)),
      uploadMemberRoomFile: (slug: string, roomId: string, file: PickedAttachment, key: string, signal: AbortSignal) =>
        withSession(({origin,token}) => this.api.uploadMemberRoomFile(origin,token,slug,roomId,file,key,signal)),
      downloadThemePackage:(id:string,size:number)=>withSession(({origin,token})=>this.api.downloadThemePackage(origin,token,id,size)),
      canUploadAttachment: (workspace: WorkspaceScope, target: AttachmentTarget) => {
        const session = this.saved;
        return !!session && generation === this.generation && this.current.phase === 'account' &&
          allowsAttachmentUpload(workspace.id, target);
      },
      uploadAttachment: (workspace: WorkspaceScope, target: AttachmentTarget, file: PickedAttachment,
        signal: AbortSignal = new AbortController().signal) => withSession(({ origin, token, userId }) =>
        this.api.uploadAttachment(origin, token, workspace, userId, target, file, signal)),
      request: (
        path: string, method: Method = 'GET', slug?: string, body?: object,
        readHeaders?: Parameters<Api['workspaceRequest']>[6], idempotencyKey?: string,
      ) => withSession(({ origin, token }) => this.api.workspaceRequest(
        origin, token, path, method, slug, body, readHeaders, idempotencyKey,
      )),
      downloadAttachment: (slug: string, id: string, size: number, signal?: AbortSignal, memberRoomId?: string) =>
        withSession(({ origin, token }) => this.api.downloadAttachment(origin, token, slug, id, size, currentSession, signal, memberRoomId)),
      downloadAttachmentFile: async (slug: string, id: string, name: string, size: number, signal?: AbortSignal, memberRoomId?: string) => {
        let staged: StagedAttachment | undefined;
        try {
          return await withSession(async ({ origin, token }) => {
            staged = await this.api.downloadAttachmentFile(origin, token, slug, id, name, size, currentSession, signal, memberRoomId);
            if (signal?.aborted) throw new AuthError('sessionChange');
            return staged;
          });
        } catch (error) {
          staged?.discard();
          throw error;
        }
      },
      authenticateSocket: (send: (payload: string) => void) => {
        send(JSON.stringify({ type: 'auth', payload: { token: currentSession().token } }));
      },
    };
  }

  restore = () => this.run(async () => {
    this.update({ phase: 'loading', user: undefined });
    const value = await this.storage.read();
    if (value !== null) {
      const data: unknown = JSON.parse(value);
      if (!data || typeof data !== 'object' || !('origin' in data) ||
          typeof data.origin !== 'string') {
        throw new AuthError('storage');
      }
      const origin = httpsOrigin(data.origin);
      // Never move a stored token to an origin different from its stored binding.
      if (origin !== data.origin) throw new AuthError('storage');
      if ('token' in data) {
        if (typeof data.token !== 'string' || !/^[\x21-\x7e]+$/.test(data.token) ||
            !('userId' in data) || typeof data.userId !== 'string' || !data.userId) {
          throw new AuthError('storage');
        }
        this.saved = { origin, token: data.token, userId: data.userId };
      } else {
        this.saved = { origin };
      }
    } else {
      this.saved = undefined;
    }
    this.update({ origin: this.saved?.origin ?? '' });
    await this.confirmSession();
  });

  changeOrigin = (value: string) => this.run(async () => {
    const origin = httpsOrigin(value);
    if (this.saved?.origin === origin) return;
    await this.saveWithoutToken(origin);
    this.nextRefresh = 0;
    this.update({ origin, phase: 'login', user: undefined });
  });

  sendCode = (email: string) => this.run(async () => {
    if (this.current.phase !== 'login' || !this.saved) return;
    await this.api.sendCode(this.saved.origin, email);
  });

  clearLoginNotice = () => {
    if (this.current.phase === 'login' && this.current.notice && !this.current.busy) {
      this.update({ notice: undefined });
    }
  };

  verifyCode = (email: string, code: string) => this.run(async () => {
    if (this.current.phase !== 'login' || !this.saved) return;
    const { origin } = this.saved;
    const { token, user: verifiedUser } = await this.api.verifyCode(origin, email, code);
    await this.save({ origin, token, userId: verifiedUser.id });
    await this.confirmSession();
  });

  browserLogin = (open:(site:string,signal:AbortSignal)=>Promise<string|undefined>,signal:AbortSignal) => this.run(async()=>{
    const saved=this.saved;
    if(this.current.phase!=='login' || !saved || saved.token || signal.aborted)return;
    const site=await this.api.browserLoginSite(saved.origin);
    if(signal.aborted)return;
    const returned=await open(site,signal);
    if(signal.aborted || returned===undefined)return;
    const token=readToken(returned);
    if(token.length>8192)throw new AuthError('protocol');
    const user=await this.api.me(saved.origin,token);
    if(signal.aborted || this.saved!==saved || this.current.phase!=='login')return;
    await this.save({origin:saved.origin,token,userId:user.id});
    this.nextRefresh=0;
    this.update({phase:'account',user});
  });

  logout = () => this.run(() => this.forgetToken());

  refresh = (force = false) => {
    const session = this.saved;
    const user = this.current.user;
    if (this.current.phase !== 'account' || !user || !session?.token ||
        (!force && (this.current.notice === 'sessionChange' || Date.now() < this.nextRefresh))) {
      return Promise.resolve(false);
    }
    const { origin, token, userId } = session;
    return this.run(async () => {
      try {
        const refreshed = await this.api.refresh(origin, token);
        if (refreshed.token !== token) await this.save({ origin, token: refreshed.token, userId });
        this.nextRefresh = Date.now() + refreshed.checkAgainInMs;
      } catch (error) {
        this.nextRefresh = Date.now() + 60_000;
        if (error instanceof AuthError && error.kind === 'signedOut') {
          await this.forgetToken('signedOut');
        } else if (error instanceof AuthError && error.kind === 'forbidden') {
          this.update({ phase: 'recovery', user: undefined });
          throw error;
        } else {
          throw error;
        }
      }
    });
  };
}
