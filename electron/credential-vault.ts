import { safeStorage } from "electron";
import type { AccountSecret, EncryptionStatus } from "../shared/types";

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
  if (!(await ensureEncryption())) {
    throw new Error("OS credential storage is unavailable. Unlock the system keychain and try again.");
  }
  const encoded = await safeStorage.encryptStringAsync(JSON.stringify(secret));
  return Buffer.from(encoded).toString("base64");
}

export async function decryptSecret(
  encoded: string,
): Promise<{ secret: AccountSecret; shouldReEncrypt: boolean }> {
  if (!(await ensureEncryption())) {
    throw new Error("OS credential storage is unavailable. Unlock the system keychain and try again.");
  }
  const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encoded, "base64"));
  const parsed = JSON.parse(decrypted.result) as Partial<AccountSecret>;
  return {
    shouldReEncrypt: decrypted.shouldReEncrypt,
    secret: {
      sipPassword: typeof parsed.sipPassword === "string" ? parsed.sipPassword : "",
      turnUsername: typeof parsed.turnUsername === "string" ? parsed.turnUsername : "",
      turnCredential: typeof parsed.turnCredential === "string" ? parsed.turnCredential : "",
    },
  };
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
