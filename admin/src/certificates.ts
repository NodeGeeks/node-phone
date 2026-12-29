import { X509Certificate } from "node:crypto";
import { HttpError } from "./types.ts";

const PEM_CERT = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
const MAX_PEM_BYTES = 64 * 1024;
const MAX_CERTIFICATES = 8;

/** Keep public certificate PEMs only. Private keys are dropped and never stored. */
export function normalizeConnectionCertificates(input: unknown): string {
  if (input === undefined || input === null || input === "") return "";
  if (typeof input !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", "PBX certificates must be PEM text.");
  }
  const trimmed = input.trim();
  if (!trimmed) return "";
  if (Buffer.byteLength(trimmed, "utf8") > MAX_PEM_BYTES) {
    throw new HttpError(400, "VALIDATION_ERROR", "The certificate text is too large.");
  }
  const pems = (trimmed.match(PEM_CERT) ?? []).map((item) => item.trim());
  if (pems.length === 0) {
    throw new HttpError(400, "VALIDATION_ERROR", "Paste the PBX certificate or CA in PEM form. Do not paste a private key.");
  }
  if (pems.length > MAX_CERTIFICATES) {
    throw new HttpError(400, "VALIDATION_ERROR", "The certificate text has too many certificates.");
  }
  for (const pem of pems) {
    try {
      new X509Certificate(pem);
    } catch {
      throw new HttpError(400, "VALIDATION_ERROR", "The certificate text is not a valid PEM certificate.");
    }
  }
  return pems.join("\n");
}
