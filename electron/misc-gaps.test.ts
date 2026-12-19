import assert from "node:assert/strict";
import test from "node:test";
import { resolveCallRecordsConfig } from "./call-records-config";
import { signAwsRequest } from "./sigv4";

test("call records config rejects bad URLs and SigV4 signs a query string", () => {
  assert.equal(
    resolveCallRecordsConfig(
      { apiBaseUrl: "not a url", region: "us-west-2", accessKeyId: "AKIA" },
      { secretAccessKey: "secret", sessionToken: "" },
      {},
    ),
    null,
  );
  assert.equal(
    resolveCallRecordsConfig(
      { apiBaseUrl: "https://user:pass@example.com", region: "us-west-2", accessKeyId: "AKIA" },
      { secretAccessKey: "secret", sessionToken: "" },
      {},
    ),
    null,
  );
  assert.equal(
    resolveCallRecordsConfig(
      { apiBaseUrl: "https://example.com", region: "bad region", accessKeyId: "AKIA" },
      { secretAccessKey: "secret", sessionToken: "" },
      {},
    ),
    null,
  );
  assert.equal(
    resolveCallRecordsConfig(
      { apiBaseUrl: "http://[not-a-host", region: "", accessKeyId: "AKIA" },
      { secretAccessKey: "secret", sessionToken: "" },
      {},
    ),
    null,
  );

  const headers = signAwsRequest({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt?prefix=a b&acl"),
    region: "us-east-1",
    service: "s3",
    body: "",
    now: new Date("2013-05-24T00:00:00.000Z"),
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    },
  });
  assert.match(headers.authorization ?? "", /Signature=/);
});
