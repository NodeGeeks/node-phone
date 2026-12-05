import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { EXTENSION_TIME_INDEX } from "./query.ts";

const template = readFileSync(new URL("../../template.yaml", import.meta.url), "utf8");

test("template is one IAM-authenticated call-records stack", () => {
  assert.match(template, /AWSTemplateFormatVersion:/);
  assert.match(template, /Transform: AWS::Serverless-2016-10-31/);
  assert.match(template, /BillingMode: PAY_PER_REQUEST/);
  assert.match(template, /PointInTimeRecoveryEnabled: true/);
  assert.match(template, /DeletionPolicy: Retain/);
  assert.match(template, new RegExp(`IndexName: ${EXTENSION_TIME_INDEX}`));
  assert.match(template, /Runtime: nodejs20\.x/);
  assert.match(template, /CodeUri: lambda\/dist/);
  assert.match(template, /Handler: index\.handler/);
  assert.equal((template.match(/AuthorizationType: AWS_IAM/g) ?? []).length, 4);
  assert.equal((template.match(/RouteKey: /g) ?? []).length, 4);
  assert.match(template, /RouteKey: "POST \/calls"\n/);
  assert.match(template, /RouteKey: "GET \/calls"\n/);
  assert.match(template, /RouteKey: "GET \/calls\/\{callId\}"\n/);
  assert.match(template, /RouteKey: "PATCH \/calls\/\{callId\}"\n/);
  assert.doesNotMatch(template, /AuthorizationType: NONE/);
  assert.doesNotMatch(template, /Authorizer: NONE/);
  assert.doesNotMatch(template, /dynamodb:Scan/);
  assert.doesNotMatch(template, /dynamodb:DeleteItem/);
  assert.match(template, /dynamodb:GetItem/);
  assert.match(template, /dynamodb:PutItem/);
  assert.match(template, /dynamodb:Query/);
  assert.match(template, /extension is that user, not the queue/);
  assert.match(template, /queueExtension is not an index key/);
});
