import assert from "node:assert/strict";
import test from "node:test";
import {
  DEVELOPMENT_DISCLAIMER,
  TERMS_BLOCKED_MESSAGE,
  TERMS_SECTIONS,
  TERMS_VERSION,
  termsAccepted,
  termsPlainText,
} from "./terms";

test("terms agreement matches only the current version", () => {
  assert.equal(termsAccepted(TERMS_VERSION), true);
  assert.equal(termsAccepted(""), false);
  assert.equal(termsAccepted("0"), false);
  assert.equal(termsAccepted(null), false);
  assert.equal(termsAccepted(undefined), false);
  assert.equal(termsAccepted("1", "2"), false);
});

test("terms and disclaimer cover the required open-source softphone points", () => {
  const text = termsPlainText();
  assert.match(DEVELOPMENT_DISCLAIMER, /majority of NodePhone was developed by Grok/);
  assert.match(text, /as-is/);
  assert.match(text, /without warranty/);
  assert.match(text, /released from liability/);
  assert.match(text, /cannot be sued or held accountable/);
  assert.match(text, /any contributors/);
  assert.match(text, /local and federal laws/);
  assert.match(text, /record calls/);
  assert.match(text, /consent/);
  assert.match(text, /terms can change/);
  assert.match(text, /not legal advice/);
  assert.match(text, /sign in/);
  assert.equal(TERMS_SECTIONS.length, 8);
  assert.match(TERMS_BLOCKED_MESSAGE, /terms of service/);
});
