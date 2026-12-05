import assert from "node:assert/strict";
import test from "node:test";
import { redactSecrets, resolveCallRecordsConfig, type CallRecordsPublicSettings, type CallRecordsSecretInput } from "./call-records-config";

const blank: CallRecordsPublicSettings = { apiBaseUrl: "", region: "", accessKeyId: "" };
const noSecret: CallRecordsSecretInput = { secretAccessKey: "", sessionToken: "" };

test("environment supplies the API base URL, region, and credentials when settings are blank", () => {
  const config = resolveCallRecordsConfig(blank, noSecret, {
    NODEPHONE_CALLS_API_URL: "https://abc.execute-api.us-west-2.amazonaws.com/",
    AWS_REGION: "us-west-2",
    AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
    AWS_SECRET_ACCESS_KEY: "secret-key",
    AWS_SESSION_TOKEN: "session-token",
  });
  assert.deepEqual(config, {
    apiBaseUrl: "https://abc.execute-api.us-west-2.amazonaws.com",
    region: "us-west-2",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "secret-key",
    sessionToken: "session-token",
  });
});

test("saved settings win over the environment", () => {
  const config = resolveCallRecordsConfig(
    { apiBaseUrl: "https://saved.example.com/records", region: "eu-west-1", accessKeyId: "saved-key" },
    { secretAccessKey: "saved-secret", sessionToken: "" },
    {
      NODEPHONE_CALLS_API_URL: "https://env.example.com",
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "env-key",
      AWS_SECRET_ACCESS_KEY: "env-secret",
    },
  );
  assert.equal(config?.apiBaseUrl, "https://saved.example.com/records");
  assert.equal(config?.region, "eu-west-1");
  assert.equal(config?.accessKeyId, "saved-key");
  assert.equal(config?.secretAccessKey, "saved-secret");
  assert.equal(config?.sessionToken, undefined);
});

test("an unset API base URL is not configured", () => {
  assert.equal(
    resolveCallRecordsConfig(blank, { secretAccessKey: "secret-key", sessionToken: "" }, { AWS_REGION: "us-west-2", AWS_ACCESS_KEY_ID: "AKIA" }),
    null,
  );
});

test("the region can be read from an execute-api hostname", () => {
  const config = resolveCallRecordsConfig(
    { apiBaseUrl: "https://abc123.execute-api.eu-central-1.amazonaws.com", region: "", accessKeyId: "" },
    { secretAccessKey: "secret-key", sessionToken: "" },
    { AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE" },
  );
  assert.equal(config?.region, "eu-central-1");
});

test("redaction removes signing secrets from a log line", () => {
  const secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  const line = redactSecrets(`request failed ${secret}`, [secret, "tok"]);
  assert.equal(line.includes(secret), false);
  assert.match(line, /\[redacted\]/);
});
