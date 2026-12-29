export type SipTransport = "udp" | "tcp" | "tls" | "ws" | "wss";
export type ConnectorKind = "3cx" | "freepbx";
export type PasswordState = "known" | "concealed" | "missing";

export interface ConnectionRecord {
  id: string;
  kind: ConnectorKind;
  name: string;
  /** SIP registrar / PBX domain the phone registers to. */
  domain: string;
  transport: SipTransport;
  websocketUrl: string;
  /** Public PEM certificates or CAs for this PBX. Private keys are not stored. */
  trustedCertificatePem: string;
  /** 3CX XAPI or FreePBX API base URL. Empty for lab-style FreePBX. */
  apiBaseUrl: string;
  createdAt: string;
  updatedAt: string;
  lastSyncAt: string | null;
  lastSyncDetail: string;
}

export interface ConnectionSecrets {
  /** 3CX service principal client id, or FreePBX API client id. */
  clientId: string;
  clientSecret: string;
}

export interface UserRecord {
  id: string;
  connectionId: string;
  extension: string;
  displayName: string;
  email: string;
  username: string;
  authUsername: string;
  passwordState: PasswordState;
  passwordNote: string;
  remoteId: string;
  updatedAt: string;
}

export interface InviteRecord {
  tokenHash: string;
  userId: string;
  connectionId: string;
  createdAt: string;
  expiresAt: string;
  redeemedAt: string | null;
}

export interface PublicUser {
  id: string;
  connectionId: string;
  extension: string;
  displayName: string;
  email: string;
  username: string;
  authUsername: string;
  passwordState: PasswordState;
  passwordNote: string;
}

export interface InvitePayload {
  displayName: string;
  username: string;
  authUsername: string;
  password: string;
  domain: string;
  transport: SipTransport;
  websocketUrl: string;
  trustedCertificatePem: string;
}

export interface AdminStore {
  listConnections(): Promise<ConnectionRecord[]>;
  getConnection(id: string): Promise<ConnectionRecord | null>;
  putConnection(record: ConnectionRecord, secrets: ConnectionSecrets): Promise<void>;
  getConnectionSecrets(id: string): Promise<ConnectionSecrets | null>;
  listUsers(connectionId: string): Promise<UserRecord[]>;
  getUser(id: string): Promise<UserRecord | null>;
  putUser(record: UserRecord, sipPassword: string | null): Promise<void>;
  getUserPassword(id: string): Promise<string | null>;
  putInvite(record: InviteRecord): Promise<void>;
  getInvite(tokenHash: string): Promise<InviteRecord | null>;
  consumeInvite(tokenHash: string, redeemedAt: string): Promise<InviteRecord | null>;
}

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}
