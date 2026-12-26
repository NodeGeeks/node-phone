import { parseLabPassword, type ParsedPassword } from "../passwords.ts";
import { HttpError } from "../types.ts";

export interface FreePbxUser {
  remoteId: string;
  extension: string;
  displayName: string;
  email: string;
  username: string;
  authUsername: string;
  password: ParsedPassword;
}

export interface FreePbxClient {
  listUsers(): Promise<FreePbxUser[]>;
  setAuthPassword(remoteId: string, password: string, displayName: string): Promise<void>;
}

/**
 * FreePBX GraphQL, when an API client is configured. SIP credentials follow
 * the local lab: extension id is the SIP username, and the secret is the
 * SIP password. GraphQL may omit extPassword; that is treated as missing.
 */
export function createFreePbxClient(options: {
  apiBaseUrl: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}): FreePbxClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = trimSlash(options.apiBaseUrl);
  let token = "";
  let tokenExpires = 0;

  async function accessToken(): Promise<string> {
    if (token && Date.now() < tokenExpires) return token;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      client_id: options.clientId,
      client_secret: options.clientSecret,
    });
    const response = await fetchImpl(`${base}/admin/api/api/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok) {
      throw new HttpError(502, "PBX_AUTH", `FreePBX token request failed with HTTP ${response.status}.`);
    }
    const json = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof json.access_token !== "string" || !json.access_token) {
      throw new HttpError(502, "PBX_AUTH", "FreePBX token response did not include access_token.");
    }
    const expiresIn = typeof json.expires_in === "number" ? json.expires_in : 3600;
    token = json.access_token;
    tokenExpires = Date.now() + Math.max(30, expiresIn - 60) * 1000;
    return token;
  }

  async function graphql(query: string, variables?: Record<string, unknown>): Promise<unknown> {
    const bearer = await accessToken();
    const response = await fetchImpl(`${base}/admin/api/api/gql`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) {
      throw new HttpError(502, "PBX_SYNC", `FreePBX GraphQL failed with HTTP ${response.status}.`);
    }
    const json = (await response.json()) as { data?: unknown; errors?: unknown };
    if (json.errors) {
      throw new HttpError(502, "PBX_SYNC", "FreePBX GraphQL returned errors.");
    }
    return json.data;
  }

  return {
    async listUsers() {
      const data = (await graphql(`{
        fetchAllExtensions {
          extension {
            extensionId
            user { name extPassword }
          }
        }
      }`)) as {
        fetchAllExtensions?: { extension?: unknown };
      };
      const rows = Array.isArray(data.fetchAllExtensions?.extension) ? data.fetchAllExtensions.extension : [];
      const users: FreePbxUser[] = [];
      for (const row of rows) {
        const mapped = mapFreePbxUser(row);
        if (mapped) users.push(mapped);
      }
      return users;
    },

    async setAuthPassword(remoteId, password, displayName) {
      await graphql(
        `mutation($id: ID!, $name: String!, $secret: String!) {
          updateExtension(input: { extensionId: $id, name: $name, extPassword: $secret }) {
            status
            message
          }
        }`,
        { id: remoteId, name: displayName, secret: password },
      );
    },
  };
}

export function mapFreePbxUser(row: unknown): FreePbxUser | null {
  if (!row || typeof row !== "object") return null;
  const record = row as Record<string, unknown>;
  const extension = stringField(record.extensionId) || stringField(record.extension);
  if (!extension) return null;
  const user = record.user && typeof record.user === "object" ? (record.user as Record<string, unknown>) : {};
  const displayName = stringField(user.name) || extension;
  return {
    remoteId: extension,
    extension,
    displayName,
    email: "",
    username: extension,
    authUsername: "",
    password: parseLabPassword(user.extPassword),
  };
}

export function labStyleUser(input: {
  extension: string;
  displayName?: string;
  password: string;
}): FreePbxUser {
  const extension = input.extension.trim();
  return {
    remoteId: extension,
    extension,
    displayName: (input.displayName ?? "").trim() || extension,
    email: "",
    username: extension,
    authUsername: "",
    password: parseLabPassword(input.password),
  };
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
