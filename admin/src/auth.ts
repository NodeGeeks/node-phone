import { createPublicKey, createVerify } from "node:crypto";
import { hashPassword, randomToken, safeEqual, verifyPassword } from "./crypto.ts";
import { HttpError } from "./types.ts";

export interface AuthConfig {
  mode: "local" | "cognito";
  localLogin: boolean;
  localUsername: string;
  localPasswordHash: string;
  sessionSecret: string;
  cognitoRegion: string;
  cognitoUserPoolId: string;
  cognitoClientId: string;
  cognitoDomain: string;
  providers: string[];
  publicBaseUrl: string;
}

export interface AdminIdentity {
  subject: string;
  email: string;
  name: string;
}

interface Session {
  identity: AdminIdentity;
  expiresAt: number;
}

const sessions = new Map<string, Session>();
const SESSION_MS = 12 * 60 * 60 * 1000;

export function createLocalAuthConfig(env: NodeJS.ProcessEnv, publicBaseUrl: string): AuthConfig {
  const username = env.ADMIN_USERNAME?.trim() || "admin";
  const password = env.ADMIN_PASSWORD?.trim() || "nodephone-local";
  return {
    mode: env.AUTH_MODE === "cognito" ? "cognito" : "local",
    localLogin: env.AUTH_MODE !== "cognito",
    localUsername: username,
    localPasswordHash: hashPassword(password),
    sessionSecret: env.SESSION_SECRET?.trim() || randomToken(24),
    cognitoRegion: env.COGNITO_REGION?.trim() || env.AWS_REGION?.trim() || "",
    cognitoUserPoolId: env.COGNITO_USER_POOL_ID?.trim() || "",
    cognitoClientId: env.COGNITO_CLIENT_ID?.trim() || "",
    cognitoDomain: env.COGNITO_DOMAIN?.trim() || "",
    providers: (env.COGNITO_PROVIDERS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
    publicBaseUrl,
  };
}

export function publicAuthConfig(config: AuthConfig) {
  return {
    mode: config.mode,
    localLogin: config.localLogin,
    cognito:
      config.mode === "cognito"
        ? {
            domain: config.cognitoDomain,
            clientId: config.cognitoClientId,
            region: config.cognitoRegion,
            userPoolId: config.cognitoUserPoolId,
            redirectUri: `${trimSlash(config.publicBaseUrl)}/`,
            providers: config.providers,
          }
        : null,
  };
}

export function loginLocal(config: AuthConfig, username: string, password: string): { token: string; identity: AdminIdentity } {
  if (!config.localLogin) throw new HttpError(403, "AUTH", "Local sign-in is disabled.");
  if (!safeEqual(username, config.localUsername) || !verifyPassword(password, config.localPasswordHash)) {
    throw new HttpError(401, "AUTH", "Sign-in failed.");
  }
  const identity = { subject: `local:${username}`, email: "", name: username };
  const token = randomToken(32);
  sessions.set(token, { identity, expiresAt: Date.now() + SESSION_MS });
  return { token, identity };
}

export function logoutLocal(token: string | undefined): void {
  if (token) sessions.delete(token);
}

export async function requireAdmin(
  config: AuthConfig,
  authorization: string | undefined,
  cookieToken: string | undefined,
): Promise<AdminIdentity> {
  const bearer = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (config.mode === "cognito") {
    if (!bearer) throw new HttpError(401, "AUTH", "Sign in required.");
    return verifyCognitoJwt(config, bearer);
  }
  const token = bearer || cookieToken || "";
  const session = token ? sessions.get(token) : undefined;
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token);
    throw new HttpError(401, "AUTH", "Sign in required.");
  }
  return session.identity;
}

async function verifyCognitoJwt(config: AuthConfig, token: string): Promise<AdminIdentity> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new HttpError(401, "AUTH", "Sign in required.");
  const header = parseJson(parts[0]);
  const payload = parseJson(parts[1]);
  const kid = typeof header.kid === "string" ? header.kid : "";
  const alg = typeof header.alg === "string" ? header.alg : "";
  if (alg !== "RS256" || !kid) throw new HttpError(401, "AUTH", "Sign in required.");
  const jwk = await cognitoJwk(config, kid);
  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  if (!verifier.verify(jwk, signature)) throw new HttpError(401, "AUTH", "Sign in required.");
  const issuer = `https://cognito-idp.${config.cognitoRegion}.amazonaws.com/${config.cognitoUserPoolId}`;
  if (payload.iss !== issuer) throw new HttpError(401, "AUTH", "Sign in required.");
  if (payload.token_use !== "access" && payload.token_use !== "id") {
    throw new HttpError(401, "AUTH", "Sign in required.");
  }
  if (payload.token_use === "access" && payload.client_id !== config.cognitoClientId) {
    throw new HttpError(401, "AUTH", "Sign in required.");
  }
  if (payload.token_use === "id" && payload.aud !== config.cognitoClientId) {
    throw new HttpError(401, "AUTH", "Sign in required.");
  }
  const exp = typeof payload.exp === "number" ? payload.exp : 0;
  if (exp * 1000 < Date.now()) throw new HttpError(401, "AUTH", "Sign in required.");
  const groups = Array.isArray(payload["cognito:groups"]) ? payload["cognito:groups"] : [];
  if (groups.length > 0 && !groups.includes("admins")) {
    throw new HttpError(403, "AUTH", "This account is not a NodePhone admin.");
  }
  return {
    subject: String(payload.sub ?? ""),
    email: typeof payload.email === "string" ? payload.email : "",
    name: typeof payload.name === "string" ? payload.name : typeof payload.username === "string" ? payload.username : "admin",
  };
}

const jwkCache = new Map<string, { keys: Array<Record<string, string>>; fetchedAt: number }>();

async function cognitoJwk(config: AuthConfig, kid: string) {
  const cacheKey = `${config.cognitoRegion}:${config.cognitoUserPoolId}`;
  let cached = jwkCache.get(cacheKey);
  if (!cached || Date.now() - cached.fetchedAt > 60 * 60 * 1000) {
    const url = `https://cognito-idp.${config.cognitoRegion}.amazonaws.com/${config.cognitoUserPoolId}/.well-known/jwks.json`;
    const response = await fetch(url);
    if (!response.ok) throw new HttpError(401, "AUTH", "Sign in required.");
    const json = (await response.json()) as { keys?: Array<Record<string, string>> };
    cached = { keys: json.keys ?? [], fetchedAt: Date.now() };
    jwkCache.set(cacheKey, cached);
  }
  const jwk = cached.keys.find((key) => key.kid === kid);
  if (!jwk) throw new HttpError(401, "AUTH", "Sign in required.");
  return createPublicKey({ key: jwk, format: "jwk" });
}

function parseJson(part: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(401, "AUTH", "Sign in required.");
  }
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}
