import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const template = readFileSync(new URL("../../infra/admin-template.yaml", import.meta.url), "utf8");

test("admin template hosts the portal without a PBX or call-records stack", () => {
  assert.match(template, /AWSTemplateFormatVersion:/);
  assert.match(template, /Transform: AWS::Serverless-2016-10-31/);
  assert.match(template, /AWS::Cognito::UserPool/);
  assert.match(template, /ProviderName: Google/);
  assert.match(template, /ProviderName: Microsoft/);
  assert.match(template, /ProviderName: Okta/);
  assert.match(template, /CodeUri: \.\.\/admin\/lambda\/dist/);
  assert.match(template, /PortalUrl:/);
  assert.match(template, /This stack does not deploy a/);
  assert.match(template, /PBX or the call-records backend/);
  assert.doesNotMatch(template, /call-records-api/);
  assert.doesNotMatch(template, /AWS::DynamoDB::Table[\s\S]*call-records/);
  assert.match(template, /BillingMode: PAY_PER_REQUEST/);
});
