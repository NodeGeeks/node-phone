import { createThreeCxClient } from "./connectors/threecx.ts";
import { createFreePbxClient, labStyleUser } from "./connectors/freepbx.ts";
import { generateSipSecret, randomId, randomToken, sha256Hex } from "./crypto.ts";
import {
  loginLocal,
  logoutLocal,
  publicAuthConfig,
  requireAdmin,
  type AuthConfig,
} from "./auth.ts";
import { normalizeConnectionCertificates } from "./certificates.ts";
import { qrSvg } from "./qr.ts";
import {
  HttpError,
  type AdminStore,
  type ConnectionRecord,
  type ConnectorKind,
  type InvitePayload,
  type PublicUser,
  type SipTransport,
  type UserRecord,
} from "./types.ts";

const TRANSPORTS: SipTransport[] = ["udp", "tcp", "tls", "ws", "wss"];
const INVITE_TTL_MS = 24 * 60 * 60 * 1000;

export interface HttpRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body: string;
}

export interface HttpResponse {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  cookies?: string[];
}

export interface HandlerDeps {
  store: AdminStore;
  auth: AuthConfig;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

export function createHandler(deps: HandlerDeps) {
  const now = deps.now ?? (() => new Date());
  return async function handler(request: HttpRequest): Promise<HttpResponse> {
    try {
      return await dispatch(request, deps, now);
    } catch (err) {
      if (err instanceof HttpError) {
        const invitePath = request.path.startsWith("/api/invites/");
        const body = json(err.statusCode, { error: err.message, code: err.code });
        return invitePath ? withCors(body) : body;
      }
      console.error(JSON.stringify({ message: "unhandled", name: err instanceof Error ? err.name : "Error" }));
      return json(500, { error: "Internal error", code: "INTERNAL" });
    }
  };
}

async function dispatch(request: HttpRequest, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const method = request.method.toUpperCase();
  const path = request.path.replace(/\/+$/, "") || "/";

  if (method === "GET" && path === "/api/health") return json(200, { ok: true });
  if (method === "GET" && path === "/api/auth/config") return json(200, publicAuthConfig(deps.auth));
  if (method === "POST" && path === "/api/auth/login") return localLogin(request, deps);
  if (method === "POST" && path === "/api/auth/logout") return localLogout(request);
  if (method === "GET" && path === "/api/me") {
    const admin = await adminOf(request, deps);
    return json(200, admin);
  }

  const redeem = path.match(/^\/api\/invites\/([^/]+)\/redeem$/);
  if (method === "OPTIONS" && (redeem || /^\/api\/invites\/[^/]+$/.test(path))) {
    return { statusCode: 204, headers: inviteCors(), body: "" };
  }
  if (method === "POST" && redeem) {
    return withCors(await redeemInvite(decodeURIComponent(redeem[1]), deps, now));
  }

  const invitePeek = path.match(/^\/api\/invites\/([^/]+)$/);
  if (method === "GET" && invitePeek) {
    return withCors(await peekInvite(decodeURIComponent(invitePeek[1]), deps, now));
  }

  await adminOf(request, deps);

  if (method === "GET" && path === "/api/connections") {
    return json(200, { items: (await deps.store.listConnections()).map(publicConnection) });
  }
  if (method === "POST" && path === "/api/connections") return createConnection(request, deps, now);
  const connection = path.match(/^\/api\/connections\/([^/]+)$/);
  if (method === "GET" && connection) {
    const record = await requireConnection(deps.store, decodeURIComponent(connection[1]));
    return json(200, publicConnection(record));
  }
  if (method === "PATCH" && connection) {
    return updateConnection(decodeURIComponent(connection[1]), request, deps, now);
  }
  const sync = path.match(/^\/api\/connections\/([^/]+)\/sync$/);
  if (method === "POST" && sync) return syncConnection(decodeURIComponent(sync[1]), deps, now);
  const users = path.match(/^\/api\/connections\/([^/]+)\/users$/);
  if (method === "GET" && users) {
    const connectionId = decodeURIComponent(users[1]);
    await requireConnection(deps.store, connectionId);
    const items = (await deps.store.listUsers(connectionId)).map(publicUser);
    return json(200, { items });
  }
  if (method === "POST" && users) return addLabUser(decodeURIComponent(users[1]), request, deps, now);
  const rotate = path.match(/^\/api\/users\/([^/]+)\/rotate-secret$/);
  if (method === "POST" && rotate) return rotateSecret(decodeURIComponent(rotate[1]), request, deps, now);
  const invite = path.match(/^\/api\/users\/([^/]+)\/invites$/);
  if (method === "POST" && invite) return createInvite(decodeURIComponent(invite[1]), deps, now);

  throw new HttpError(404, "NOT_FOUND", "Route not found");
}

async function adminOf(request: HttpRequest, deps: HandlerDeps) {
  return requireAdmin(deps.auth, header(request, "authorization"), cookie(request, "np_admin"));
}

function localLogin(request: HttpRequest, deps: HandlerDeps): HttpResponse {
  const body = readJson(request);
  const username = stringField(body.username);
  const password = stringField(body.password);
  const result = loginLocal(deps.auth, username, password);
  return json(200, result.identity, {
    "set-cookie": `np_admin=${result.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`,
  });
}

function localLogout(request: HttpRequest): HttpResponse {
  logoutLocal(cookie(request, "np_admin") ?? bearer(request));
  return json(200, { ok: true }, { "set-cookie": "np_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" });
}

async function createConnection(request: HttpRequest, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const body = readJson(request);
  const kind = stringField(body.kind) as ConnectorKind;
  if (kind !== "3cx" && kind !== "freepbx") throw new HttpError(400, "VALIDATION_ERROR", "kind must be 3cx or freepbx.");
  const domain = stringField(body.domain);
  if (!domain) throw new HttpError(400, "VALIDATION_ERROR", "SIP domain is required.");
  const transport = parseTransport(body.transport, kind === "3cx" ? "udp" : "udp");
  const stamp = now().toISOString();
  const record: ConnectionRecord = {
    id: randomId(),
    kind,
    name: stringField(body.name) || (kind === "3cx" ? "3CX" : "FreePBX / Asterisk"),
    domain,
    transport,
    websocketUrl: stringField(body.websocketUrl),
    trustedCertificatePem: normalizeConnectionCertificates(body.trustedCertificatePem),
    apiBaseUrl: stringField(body.apiBaseUrl),
    createdAt: stamp,
    updatedAt: stamp,
    lastSyncAt: null,
    lastSyncDetail: "",
  };
  if (kind === "3cx" && !record.apiBaseUrl) {
    throw new HttpError(400, "VALIDATION_ERROR", "3CX API base URL is required, for example https://pbx.example.com:5001.");
  }
  const secrets = {
    clientId: stringField(body.clientId),
    clientSecret: stringField(body.clientSecret),
  };
  if (kind === "3cx" && (!secrets.clientId || !secrets.clientSecret)) {
    throw new HttpError(400, "VALIDATION_ERROR", "3CX client id and client secret are required.");
  }
  await deps.store.putConnection(record, secrets);
  return json(201, publicConnection(record));
}

async function updateConnection(
  id: string,
  request: HttpRequest,
  deps: HandlerDeps,
  now: () => Date,
): Promise<HttpResponse> {
  const connection = await requireConnection(deps.store, id);
  const secrets = (await deps.store.getConnectionSecrets(id)) ?? { clientId: "", clientSecret: "" };
  const body = readJson(request);
  const next: ConnectionRecord = {
    ...connection,
    trustedCertificatePem:
      "trustedCertificatePem" in body
        ? normalizeConnectionCertificates(body.trustedCertificatePem)
        : connectionCertificates(connection),
    updatedAt: now().toISOString(),
  };
  await deps.store.putConnection(next, secrets);
  return json(200, publicConnection(next));
}

async function syncConnection(id: string, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const connection = await requireConnection(deps.store, id);
  const secrets = (await deps.store.getConnectionSecrets(id)) ?? { clientId: "", clientSecret: "" };
  const stamp = now().toISOString();
  let detail = "";
  if (connection.kind === "3cx") {
    const client = createThreeCxClient({
      apiBaseUrl: connection.apiBaseUrl,
      clientId: secrets.clientId,
      clientSecret: secrets.clientSecret,
      fetchImpl: deps.fetchImpl,
    });
    const remote = await client.listUsers();
    for (const user of remote) {
      await upsertSyncedUser(deps.store, connection.id, user, stamp);
    }
    const concealed = remote.filter((user) => user.password.state === "concealed").length;
    detail =
      concealed > 0
        ? `Synced ${remote.length} users. ${concealed} AuthPassword field${concealed === 1 ? " was" : "s were"} concealed by 3CX.`
        : `Synced ${remote.length} users from 3CX XAPI.`;
  } else if (connection.apiBaseUrl && secrets.clientId && secrets.clientSecret) {
    const client = createFreePbxClient({
      apiBaseUrl: connection.apiBaseUrl,
      clientId: secrets.clientId,
      clientSecret: secrets.clientSecret,
      fetchImpl: deps.fetchImpl,
    });
    const remote = await client.listUsers();
    for (const user of remote) {
      await upsertSyncedUser(deps.store, connection.id, user, stamp);
    }
    const missing = remote.filter((user) => user.password.state !== "known").length;
    detail =
      missing > 0
        ? `Synced ${remote.length} FreePBX extensions. ${missing} did not include a SIP secret.`
        : `Synced ${remote.length} FreePBX extensions.`;
  } else {
    const existing = await deps.store.listUsers(connection.id);
    detail = `Lab-style FreePBX/Asterisk connection. ${existing.length} SIP user${existing.length === 1 ? "" : "s"} stored locally. Add extensions with the username and password from the PBX.`;
  }
  const next = { ...connection, lastSyncAt: stamp, lastSyncDetail: detail, updatedAt: stamp };
  await deps.store.putConnection(next, secrets);
  return json(200, { connection: publicConnection(next), users: (await deps.store.listUsers(connection.id)).map(publicUser) });
}

async function addLabUser(connectionId: string, request: HttpRequest, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const connection = await requireConnection(deps.store, connectionId);
  if (connection.kind !== "freepbx") {
    throw new HttpError(400, "VALIDATION_ERROR", "Manual SIP users are for the FreePBX/Asterisk connector.");
  }
  const body = readJson(request);
  const mapped = labStyleUser({
    extension: stringField(body.extension) || stringField(body.username),
    displayName: stringField(body.displayName),
    password: stringField(body.password),
  });
  if (!mapped.extension) throw new HttpError(400, "VALIDATION_ERROR", "Extension is required.");
  if (mapped.password.state !== "known") throw new HttpError(400, "VALIDATION_ERROR", mapped.password.note);
  const stamp = now().toISOString();
  const record = await upsertSyncedUser(deps.store, connection.id, mapped, stamp);
  return json(201, publicUser(record));
}

async function rotateSecret(userId: string, request: HttpRequest, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const user = await requireUser(deps.store, userId);
  const connection = await requireConnection(deps.store, user.connectionId);
  const secrets = (await deps.store.getConnectionSecrets(connection.id)) ?? { clientId: "", clientSecret: "" };
  const body = request.body ? readJson(request) : {};
  const password = stringField(body.password) || generateSipSecret();
  if (connection.kind === "3cx") {
    const client = createThreeCxClient({
      apiBaseUrl: connection.apiBaseUrl,
      clientId: secrets.clientId,
      clientSecret: secrets.clientSecret,
      fetchImpl: deps.fetchImpl,
    });
    await client.setAuthPassword(user.remoteId, password);
  } else if (connection.apiBaseUrl && secrets.clientId && secrets.clientSecret) {
    const client = createFreePbxClient({
      apiBaseUrl: connection.apiBaseUrl,
      clientId: secrets.clientId,
      clientSecret: secrets.clientSecret,
      fetchImpl: deps.fetchImpl,
    });
    await client.setAuthPassword(user.remoteId, password, user.displayName);
  }
  const next: UserRecord = {
    ...user,
    passwordState: "known",
    passwordNote: "Admin set a new SIP secret. Rotate it on the PBX if the connector could not write it.",
    updatedAt: now().toISOString(),
  };
  await deps.store.putUser(next, password);
  return json(200, { user: publicUser(next), password });
}

async function createInvite(userId: string, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const user = await requireUser(deps.store, userId);
  const connection = await requireConnection(deps.store, user.connectionId);
  const password = await deps.store.getUserPassword(user.id);
  if (user.passwordState !== "known" || !password) {
    throw new HttpError(
      409,
      "PASSWORD_UNAVAILABLE",
      user.passwordNote || "This user has no usable SIP password. Set a new secret before creating an invite.",
    );
  }
  const token = randomToken(32);
  const created = now();
  const expires = new Date(created.getTime() + INVITE_TTL_MS);
  await deps.store.putInvite({
    tokenHash: sha256Hex(token),
    userId: user.id,
    connectionId: connection.id,
    createdAt: created.toISOString(),
    expiresAt: expires.toISOString(),
    redeemedAt: null,
  });
  const inviteUrl = `${trimSlash(deps.auth.publicBaseUrl)}/i/${token}`;
  return json(201, {
    inviteUrl,
    expiresAt: expires.toISOString(),
    qrSvg: await qrSvg(inviteUrl),
    user: publicUser(user),
  });
}

async function peekInvite(token: string, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const invite = await loadInvite(deps.store, token, now, false);
  const user = await requireUser(deps.store, invite.userId);
  const connection = await requireConnection(deps.store, invite.connectionId);
  return json(200, {
    displayName: user.displayName,
    extension: user.extension,
    expiresAt: invite.expiresAt,
    redeemed: Boolean(invite.redeemedAt),
    connectionName: connection.name,
  });
}

async function redeemInvite(token: string, deps: HandlerDeps, now: () => Date): Promise<HttpResponse> {
  const invite = await loadInvite(deps.store, token, now, true);
  const consumed = await deps.store.consumeInvite(invite.tokenHash, now().toISOString());
  if (!consumed) throw new HttpError(410, "INVITE_USED", "This invite was already used.");
  const user = await requireUser(deps.store, invite.userId);
  const connection = await requireConnection(deps.store, invite.connectionId);
  const password = await deps.store.getUserPassword(user.id);
  if (!password) throw new HttpError(409, "PASSWORD_UNAVAILABLE", "The SIP password is no longer available.");
  const payload: InvitePayload = {
    displayName: user.displayName,
    username: user.username,
    authUsername: user.authUsername,
    password,
    domain: connection.domain,
    transport: connection.transport,
    websocketUrl: connection.websocketUrl,
    trustedCertificatePem: connectionCertificates(connection),
  };
  return json(200, payload);
}

async function loadInvite(store: AdminStore, token: string, now: () => Date, forRedeem: boolean) {
  if (!token) throw new HttpError(404, "NOT_FOUND", "Invite not found.");
  const invite = await store.getInvite(sha256Hex(token));
  if (!invite) throw new HttpError(404, "NOT_FOUND", "Invite not found.");
  if (new Date(invite.expiresAt).getTime() < now().getTime()) {
    throw new HttpError(410, "INVITE_EXPIRED", "This invite has expired.");
  }
  if (forRedeem && invite.redeemedAt) throw new HttpError(410, "INVITE_USED", "This invite was already used.");
  return invite;
}

async function upsertSyncedUser(
  store: AdminStore,
  connectionId: string,
  remote: {
    remoteId: string;
    extension: string;
    displayName: string;
    email: string;
    username: string;
    authUsername: string;
    password: { state: "known"; password: string } | { state: "concealed" | "missing"; note: string };
  },
  stamp: string,
): Promise<UserRecord> {
  const existing = (await store.listUsers(connectionId)).find((user) => user.extension === remote.extension);
  const id = existing?.id ?? randomId();
  const known = remote.password.state === "known";
  const keepLocal = !known && existing?.passwordState === "known";
  const record: UserRecord = {
    id,
    connectionId,
    extension: remote.extension,
    displayName: remote.displayName,
    email: remote.email,
    username: remote.username,
    authUsername: remote.authUsername,
    passwordState: known || keepLocal ? "known" : remote.password.state === "known" ? "missing" : remote.password.state,
    passwordNote: known
      ? ""
      : keepLocal
        ? existing?.passwordNote || "Admin-set SIP secret."
        : remote.password.state === "known"
          ? ""
          : remote.password.note,
    remoteId: remote.remoteId,
    updatedAt: stamp,
  };
  await store.putUser(record, remote.password.state === "known" ? remote.password.password : null);
  return record;
}

async function requireConnection(store: AdminStore, id: string): Promise<ConnectionRecord> {
  const found = await store.getConnection(id);
  if (!found) throw new HttpError(404, "NOT_FOUND", "Connection not found.");
  return found;
}

async function requireUser(store: AdminStore, id: string): Promise<UserRecord> {
  const found = await store.getUser(id);
  if (!found) throw new HttpError(404, "NOT_FOUND", "User not found.");
  return found;
}

function connectionCertificates(connection: ConnectionRecord): string {
  return typeof connection.trustedCertificatePem === "string" ? connection.trustedCertificatePem : "";
}

function publicConnection(connection: ConnectionRecord): ConnectionRecord {
  return {
    ...connection,
    trustedCertificatePem: connectionCertificates(connection),
  };
}

function publicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    connectionId: user.connectionId,
    extension: user.extension,
    displayName: user.displayName,
    email: user.email,
    username: user.username,
    authUsername: user.authUsername,
    passwordState: user.passwordState,
    passwordNote: user.passwordNote,
  };
}

function parseTransport(value: unknown, fallback: SipTransport): SipTransport {
  const transport = typeof value === "string" ? value.toLowerCase() : fallback;
  if (!TRANSPORTS.includes(transport as SipTransport)) {
    throw new HttpError(400, "VALIDATION_ERROR", "Transport must be UDP, TCP, TLS, WS, or WSS.");
  }
  return transport as SipTransport;
}

function readJson(request: HttpRequest): Record<string, unknown> {
  if (!request.body) return {};
  try {
    const parsed = JSON.parse(request.body) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new HttpError(400, "VALIDATION_ERROR", "JSON object required.");
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, "VALIDATION_ERROR", "JSON object required.");
  }
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function header(request: HttpRequest, name: string): string | undefined {
  const found = Object.entries(request.headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found?.[1];
}

function cookie(request: HttpRequest, name: string): string | undefined {
  const raw = header(request, "cookie");
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function bearer(request: HttpRequest): string | undefined {
  const authorization = header(request, "authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : undefined;
}

function json(statusCode: number, body: unknown, extra: Record<string, string> = {}): HttpResponse {
  return {
    statusCode,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extra,
    },
    body: JSON.stringify(body),
  };
}

function inviteCors(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, accept",
  };
}

function withCors(response: HttpResponse): HttpResponse {
  return { ...response, headers: { ...response.headers, ...inviteCors() } };
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
