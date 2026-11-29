import { AuthError } from './auth.ts';

type AccessDenial = 'forbidden' | 'missing';
export type ChatPermission = { version: symbol; denial?: AccessDenial };

export class WorkspaceChatAccess {
  private permissions = new Map<string, ChatPermission>();
  private readonly listeners = new Set<() => void>();

  snapshot = (): ReadonlyMap<string, ChatPermission> => this.permissions;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(id: string, permission: ChatPermission) {
    this.permissions = new Map(this.permissions).set(id, permission);
    for (const listener of this.listeners) listener();
  }

  deny(id: string, denial: AccessDenial) {
    this.update(id, { version: Symbol(), denial });
  }

  async verify<T>(id: string, observed: ChatPermission | undefined, read: () => Promise<T>): Promise<T> {
    try {
      const data = await read();
      if (observed?.denial && this.permissions.get(id) === observed) {
        this.update(id, { version: observed.version });
      }
      return data;
    } catch (error) {
      if (error instanceof AuthError && (error.kind === 'forbidden' || error.kind === 'missing')) {
        // A denial invalidates every read already in flight, including recovery reads.
        this.deny(id, error.kind);
      }
      throw error;
    }
  }
}

export function createChatAccess() {
  // This directory lasts for the authenticated identity, across workspace mounts.
  const workspaces = new Map<string, WorkspaceChatAccess>();
  return (id: string) => {
    let access = workspaces.get(id);
    if (!access) {
      access = new WorkspaceChatAccess();
      workspaces.set(id, access);
    }
    return access;
  };
}
