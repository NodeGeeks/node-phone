import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAuthPassword, parseLabPassword } from "./passwords.ts";

test("3CX AuthPassword string is usable", () => {
  assert.deepEqual(parseAuthPassword("s3cret-Value"), { state: "known", password: "s3cret-Value" });
});

test("3CX ConcealedPassword is reported and not treated as a secret", () => {
  const parsed = parseAuthPassword({
    "@odata.type": "Pbx.ConcealedPassword",
    Concealed: true,
    Value: "should-not-use",
  });
  assert.equal(parsed.state, "concealed");
  if (parsed.state === "concealed") {
    assert.match(parsed.note, /concealed AuthPassword/i);
  }
});

test("empty AuthPassword is missing", () => {
  assert.equal(parseAuthPassword("").state, "missing");
  assert.equal(parseAuthPassword(null).state, "missing");
});

test("placeholder masks are concealed", () => {
  assert.equal(parseAuthPassword("********").state, "concealed");
});

test("lab-style password is required", () => {
  assert.equal(parseLabPassword("lab-1001").state, "known");
  assert.equal(parseLabPassword("").state, "missing");
});
