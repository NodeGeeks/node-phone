import type {
  AdminStore,
  ConnectionRecord,
  ConnectionSecrets,
  InviteRecord,
  UserRecord,
} from "./types.ts";

interface StoredUser extends UserRecord {
  sipPassword: string | null;
}

export class MemoryAdminStore implements AdminStore {
  private readonly connections = new Map<string, ConnectionRecord>();
  private readonly connectionSecrets = new Map<string, ConnectionSecrets>();
  private readonly users = new Map<string, StoredUser>();
  private readonly invites = new Map<string, InviteRecord>();

  async listConnections(): Promise<ConnectionRecord[]> {
    return [...this.connections.values()].map((item) => structuredClone(item));
  }

  async getConnection(id: string): Promise<ConnectionRecord | null> {
    const found = this.connections.get(id);
    return found ? structuredClone(found) : null;
  }

  async putConnection(record: ConnectionRecord, secrets: ConnectionSecrets): Promise<void> {
    this.connections.set(record.id, structuredClone(record));
    this.connectionSecrets.set(record.id, structuredClone(secrets));
  }

  async getConnectionSecrets(id: string): Promise<ConnectionSecrets | null> {
    const found = this.connectionSecrets.get(id);
    return found ? structuredClone(found) : null;
  }

  async listUsers(connectionId: string): Promise<UserRecord[]> {
    return [...this.users.values()]
      .filter((user) => user.connectionId === connectionId)
      .map((user) => publicUser(user));
  }

  async getUser(id: string): Promise<UserRecord | null> {
    const found = this.users.get(id);
    return found ? publicUser(found) : null;
  }

  async putUser(record: UserRecord, sipPassword: string | null): Promise<void> {
    const previous = this.users.get(record.id);
    this.users.set(record.id, {
      ...structuredClone(record),
      sipPassword: sipPassword ?? previous?.sipPassword ?? null,
    });
  }

  async getUserPassword(id: string): Promise<string | null> {
    return this.users.get(id)?.sipPassword ?? null;
  }

  async putInvite(record: InviteRecord): Promise<void> {
    this.invites.set(record.tokenHash, structuredClone(record));
  }

  async getInvite(tokenHash: string): Promise<InviteRecord | null> {
    const found = this.invites.get(tokenHash);
    return found ? structuredClone(found) : null;
  }

  async consumeInvite(tokenHash: string, redeemedAt: string): Promise<InviteRecord | null> {
    const found = this.invites.get(tokenHash);
    if (!found || found.redeemedAt) return null;
    const next = { ...found, redeemedAt };
    this.invites.set(tokenHash, next);
    return structuredClone(next);
  }
}

function publicUser(user: StoredUser): UserRecord {
  const { sipPassword: _sipPassword, ...rest } = user;
  return structuredClone(rest);
}
