const LEAKED_KEYS = [
  "password",
  "sipPassword",
  "authorizationPassword",
  "turnPassword",
  "turnCredential",
  "turnUsername",
  "credential",
] as const;

export interface LeakedSecrets {
  record: Record<string, unknown>;
  sipPassword?: string;
  turnUsername?: string;
  turnCredential?: string;
}

/** Pull secret fields off a record so they cannot be written beside account settings. */
export function takeLeakedSecrets(input: Record<string, unknown>): LeakedSecrets {
  const record: Record<string, unknown> = { ...input };
  const sipPassword = firstString(record.password, record.sipPassword, record.authorizationPassword);
  const turnUsername = typeof record.turnUsername === "string" ? record.turnUsername : undefined;
  const turnCredential = firstString(record.turnCredential, record.turnPassword, record.credential);
  for (const key of LEAKED_KEYS) delete record[key];
  return {
    record,
    sipPassword: sipPassword || undefined,
    turnUsername: turnUsername || undefined,
    turnCredential: turnCredential || undefined,
  };
}

export function containsSecretValue(value: unknown, secret: string): boolean {
  if (!secret) return false;
  return JSON.stringify(value).includes(secret);
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}
