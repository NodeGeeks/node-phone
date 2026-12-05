import assert from "node:assert/strict";
import { test } from "node:test";

import { buildListQuery, EXTENSION_TIME_INDEX } from "./query.ts";

const base = { extension: "1001", limit: 50 };

test("list query keys off extension and optional time bounds", () => {
  const neither = buildListQuery(EXTENSION_TIME_INDEX, base);
  assert.equal(neither.keyConditionExpression, "#extension = :extension");
  assert.deepEqual(neither.expressionAttributeNames, { "#extension": "extension" });
  assert.equal(neither.scanIndexForward, false);
  assert.equal(neither.limit, 50);

  const both = buildListQuery(EXTENSION_TIME_INDEX, {
    ...base,
    from: "2026-12-05T16:00:00.000Z",
    to: "2026-12-05T17:00:00.000Z",
  });
  assert.match(both.keyConditionExpression, /BETWEEN :from AND :to/);
  assert.equal(both.expressionAttributeValues[":from"], "2026-12-05T16:00:00.000Z");
  assert.equal(both.expressionAttributeValues[":to"], "2026-12-05T17:00:00.000Z");

  const fromOnly = buildListQuery(EXTENSION_TIME_INDEX, {
    ...base,
    from: "2026-12-05T16:00:00.000Z",
  });
  assert.match(fromOnly.keyConditionExpression, /#startedAt >= :from/);
  assert.equal(fromOnly.expressionAttributeValues[":to"], undefined);

  const toOnly = buildListQuery(EXTENSION_TIME_INDEX, {
    ...base,
    to: "2026-12-05T17:00:00.000Z",
  });
  assert.match(toOnly.keyConditionExpression, /#startedAt <= :to/);
  assert.equal(toOnly.expressionAttributeNames["#startedAt"], "startedAt");
});

test("exclusive start key is forwarded unchanged", () => {
  const key = {
    callId: "call-1",
    extension: "1001",
    startedAt: "2026-12-05T16:00:00.000Z",
  };
  const built = buildListQuery(EXTENSION_TIME_INDEX, { ...base, exclusiveStartKey: key });
  assert.deepEqual(built.exclusiveStartKey, key);
});
