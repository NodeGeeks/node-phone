import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeConnectionCertificates } from "./certificates.ts";

test("connection certificates keep public PEMs and drop a private key", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-phone-admin-cert-"));
  try {
    const key = path.join(dir, "key.pem");
    const cert = path.join(dir, "cert.pem");
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "rsa:2048", "-keyout", key, "-out", cert, "-days", "1", "-nodes", "-subj", "/CN=pbx.local"],
      { stdio: "ignore" },
    );
    const pem = readFileSync(cert, "utf8");
    const privateKey = readFileSync(key, "utf8");
    const normalized = normalizeConnectionCertificates(`${pem}\n${privateKey}`);
    assert.match(normalized, /BEGIN CERTIFICATE/);
    assert.equal(normalized.includes("PRIVATE KEY"), false);
    assert.equal(normalizeConnectionCertificates(""), "");
    assert.throws(() => normalizeConnectionCertificates(privateKey), /private key|PEM/);
    assert.throws(() => normalizeConnectionCertificates("not a cert"), /PEM/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
