export interface CallRecordsPublicSettings {
  apiBaseUrl: string;
  region: string;
  accessKeyId: string;
}

export interface CallRecordsSecretInput {
  secretAccessKey: string;
  sessionToken: string;
}

export interface CallRecordsConfig {
  apiBaseUrl: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/**
 * A non-empty app setting wins. Blank settings fall back to the environment.
 * Returns null when the URL, region, or credentials are incomplete.
 */
export function resolveCallRecordsConfig(
  settings: CallRecordsPublicSettings,
  secret: CallRecordsSecretInput,
  env: Record<string, string | undefined>,
): CallRecordsConfig | null {
  const apiBaseUrl = normalizeBaseUrl(first(settings.apiBaseUrl, env.NODEPHONE_CALLS_API_URL));
  if (!apiBaseUrl) return null;
  const region =
    first(settings.region, env.NODEPHONE_CALLS_REGION, env.AWS_REGION, env.AWS_DEFAULT_REGION) ||
    regionFromApiUrl(apiBaseUrl);
  const accessKeyId = first(settings.accessKeyId, env.NODEPHONE_CALLS_ACCESS_KEY_ID, env.AWS_ACCESS_KEY_ID);
  const secretAccessKey = first(secret.secretAccessKey, env.NODEPHONE_CALLS_SECRET_ACCESS_KEY, env.AWS_SECRET_ACCESS_KEY);
  const sessionToken = first(secret.sessionToken, env.NODEPHONE_CALLS_SESSION_TOKEN, env.AWS_SESSION_TOKEN);
  if (!region || !/^[A-Za-z0-9-]+$/.test(region) || !accessKeyId || !secretAccessKey) return null;
  return {
    apiBaseUrl,
    region,
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
  };
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let next = text;
  for (const secret of secrets) {
    if (secret.length < 4) continue;
    next = next.split(secret).join("[redacted]");
  }
  return next;
}

function first(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function normalizeBaseUrl(value: string): string | null {
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  url.hash = "";
  url.search = "";
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path || "/";
  const text = url.toString().replace(/\/+$/, "");
  return text || null;
}

function regionFromApiUrl(base: string): string {
  try {
    const match = new URL(base).hostname.match(/\.execute-api\.([a-z0-9-]+)\.amazonaws\.com$/i);
    return match?.[1] ?? "";
  } catch {
    return "";
  }
}
