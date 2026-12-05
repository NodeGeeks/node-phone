import { safeStorage } from "electron";
import type { AccountSecret, EncryptionStatus } from "../shared/types";

export interface CallRecordsSecret {
  secretAccessKey: string;
  sessionToken: string;
}

export async function encryptionStatus(): Promise<EncryptionStatus> {
  const available = await ensureEncryption();
  const backend = safeStorage.getSelectedStorageBackend();
  return {
    available,
    backend,
    fallback: backend === "basic_text",
  };
}

export async function encryptSecret(secret: AccountSecret): Promise<string> {
  return encryptJson(secret);
}

export async function decryptSecret(
  encoded: string,
): Promise<{ secret: AccountSecret; shouldReEncrypt: boolean }> {
  const decoded = await decryptJson(encoded);
  const parsed = asRecord(decoded.value);
  return {
    shouldReEncrypt: decoded.shouldReEncrypt,
    secret: {
      sipPassword: typeof parsed.sipPassword === "string" ? parsed.sipPassword : "",
      turnUsername: typeof parsed.turnUsername === "string" ? parsed.turnUsername : "",
      turnCredential: typeof parsed.turnCredential === "string" ? parsed.turnCredential : "",
    },
  };
}

export async function encryptCallRecordsSecret(secret: CallRecordsSecret): Promise<string> {
  return encryptJson({
    secretAccessKey: secret.secretAccessKey,
    sessionToken: secret.sessionToken,
  });
}

export async function encryptCallControlToken(token: string): Promise<string> {
  return encryptJson({ token });
}

export async function decryptCallControlToken(
  encoded: string,
): Promise<{ token: string; shouldReEncrypt: boolean }> {
  const decoded = await decryptJson(encoded);
  const parsed = asRecord(decoded.value);
  return {
    shouldReEncrypt: decoded.shouldReEncrypt,
    token: typeof parsed.token === "string" ? parsed.token : "",
  };
}

export async function decryptCallRecordsSecret(
  encoded: string,
): Promise<{ secret: CallRecordsSecret; shouldReEncrypt: boolean }> {
  const decoded = await decryptJson(encoded);
  const parsed = asRecord(decoded.value);
  return {
    shouldReEncrypt: decoded.shouldReEncrypt,
    secret: {
      secretAccessKey: typeof parsed.secretAccessKey === "string" ? parsed.secretAccessKey : "",
      sessionToken: typeof parsed.sessionToken === "string" ? parsed.sessionToken : "",
    },
  };
}

async function encryptJson(value: unknown): Promise<string> {
  if (!(await ensureEncryption())) {
    throw new Error("OS credential storage is unavailable. Unlock the system keychain and try again.");
  }
  const encoded = await safeStorage.encryptStringAsync(JSON.stringify(value));
  return Buffer.from(encoded).toString("base64");
}

async function decryptJson(encoded: string): Promise<{ value: unknown; shouldReEncrypt: boolean }> {
  if (!(await ensureEncryption())) {
    throw new Error("OS credential storage is unavailable. Unlock the system keychain and try again.");
  }
  const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, "base64"));
  return { value: JSON.parse(decrypted.result) as unknown, shouldReEncrypt: decrypted.shouldReEncrypt };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

async function ensureEncryption(): Promise<boolean> {
  if (await safeStorage.isAsyncEncryptionAvailable()) return true;
  if (process.platform === "linux") {
    // No secret service on this session. Electron's basic_text backend still
    // stores ciphertext, so the SIP password is not written in plaintext.
    safeStorage.setUsePlainTextEncryption(true);
  }
  return safeStorage.isAsyncEncryptionAvailable();
}
