import assert from "node:assert/strict";
import test from "node:test";
import { signAwsRequest } from "./sigv4";

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";

test("matches the AWS Signature Version 4 GET example", () => {
  const headers = signAwsRequest({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    region: "us-east-1",
    service: "s3",
    body: "",
    headers: { Range: "bytes=0-9" },
    now: new Date("2013-05-24T00:00:00.000Z"),
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: SECRET,
    },
  });
  assert.equal(
    headers.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
  assert.equal(headers.authorization?.includes(SECRET), false);
});

test("a session token is signed and is not the signature key", () => {
  const token = "session-token-value";
  const headers = signAwsRequest({
    method: "POST",
    url: new URL("https://abc.execute-api.us-west-2.amazonaws.com/calls"),
    region: "us-west-2",
    service: "execute-api",
    body: "{}",
    headers: { "content-type": "application/json" },
    now: new Date("2026-12-05T16:00:00.000Z"),
    credentials: {
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: SECRET,
      sessionToken: token,
    },
  });
  assert.equal(headers["x-amz-security-token"], token);
  assert.match(headers.authorization ?? "", /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token/);
  assert.equal(headers.authorization?.includes(SECRET), false);
});
