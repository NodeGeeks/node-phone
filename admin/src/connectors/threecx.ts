import { parseAuthPassword, type ParsedPassword } from "../passwords.ts";
import { HttpError } from "../types.ts";

export interface ThreeCxUser {
  remoteId: string;
  extension: string;
  displayName: string;
  email: string;
  username: string;
  authUsername: string;
  password: ParsedPassword;
}

export interface ThreeCxClient {
  listUsers(): Promise<ThreeCxUser[]>;
  setAuthPassword(remoteId: string, password: string): Promise<void>;
}

export function createThreeCxClient(options: {
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}): ThreeCxClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = trimSlash(options.apiBaseUrl);
  let token = "";
  let tokenExpires = 0;

  async function accessToken(): Promise<string> {
    if (token && Date.now() < tokenExpires) return token;
    const body = new URLSearchParams({
      client_id: options.clientId,
      client_secret: options.clientSecret,
      grant_type: "client_credentials",
    });
    const response = await fetchImpl(`${base}/connect/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw new HttpError(502, "PBX_AUTH", `3CX token request failed with HTTP ${response.status}.`);
    }
    const json = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof json.access_token !== "string" || !json.access_token) {
      throw new HttpError(502, "PBX_AUTH", "3CX token response did not include access_token.");
    }
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
    token = json.access_token;
    tokenExpires = Date.now() + Math.max(30, expiresIn - 60) * 1000;
    return token;
  }

  async function xapi(path: string, init: RequestInit = {}): Promise<Response> {
    const bearer = await accessToken();
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${bearer}`);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    return fetchImpl(`${base}/xapi/v1${path}`, { ...init, headers });
  }

  return {
    async listUsers() {
      const users: ThreeCxUser[] = [];
      let skip = 0;
      for (;;) {
        const query = new URLSearchParams({
          $select: "Id,Number,FirstName,LastName,EmailAddress,AuthID,AuthPassword",
          $top: "100",
          $skip: String(skip),
        });
        const response = await xapi(`/Users?${query.toString()}`);
        if (!response.ok) {
          throw new HttpError(502, "PBX_SYNC", `3CX Users list failed with HTTP ${response.status}.`);
        }
        const json = (await response.json()) as { value?: unknown };
        const page = Array.isArray(json.value) ? json.value : [];
        for (const row of page) {
          const mapped = mapThreeCxUser(row);
          if (mapped) users.push(mapped);
        }
        if (page.length < 100) break;
        skip += page.length;
      }
      return users;
    },

    async setAuthPassword(remoteId, password) {
      const response = await xapi(`/Users(${encodeURIComponent(remoteId)})`, {
        method: "PATCH",
        body: JSON.stringify({ AuthPassword: password }),
      });
      if (!response.ok) {
        throw new HttpError(
          502,
          "PBX_ROTATE",
          `3CX did not accept the new AuthPassword (HTTP ${response.status}).`,
        );
      }
    },
  };
}

export function mapThreeCxUser(row: unknown): ThreeCxUser | null {
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const extension = stringField(record.Number);
  if (!extension) return null;
  const authId = stringField(record.AuthID);
  const first = stringField(record.FirstName);
  const last = stringField(record.LastName);
  const displayName = [first, last].filter(Boolean).join(" ") || extension;
  const remoteId = record.Id == null ? extension : String(record.Id);
  return {
    remoteId,
    extension,
    displayName,
    email: stringField(record.EmailAddress),
    username: extension,
    authUsername: authId || extension,
    password: parseAuthPassword(record.AuthPassword),
  };
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
