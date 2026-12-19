import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { recordingFileName } from "../shared/call-recording";
import { listCallRecordings, parseRecordingSave, resolveRecordingPath } from "./recordings";

const STARTED = Date.UTC(2026, 11, 6, 21, 39, 0, 7);

test("recording save accepts ArrayBuffer bytes and list skips directories", async () => {
  const fileName = recordingFileName("1002", STARTED, "both");
  const parsed = parseRecordingSave({ fileName, bytes: new Uint8Array([1, 2, 3]).buffer });
  assert.deepEqual(parsed.bytes, new Uint8Array([1, 2, 3]));
  assert.throws(() => parseRecordingSave(null), /Invalid recording/);
  assert.throws(() => parseRecordingSave({ fileName, bytes: "nope" }), /invalid/);

  const root = await mkdtemp(path.join(os.tmpdir(), "node-phone-rec-gap-"));
  try {
    await mkdir(path.join(root, fileName));
    await writeFile(path.join(root, recordingFileName("1003", STARTED + 1, "local")), new Uint8Array([9]));
    const listed = await listCallRecordings(root);
    assert.equal(listed.files.length, 1);
    assert.equal(listed.files[0]?.fileName, recordingFileName("1003", STARTED + 1, "local"));
    const asFile = path.join(root, "not-a-dir");
    await writeFile(asFile, "x");
    await assert.rejects(listCallRecordings(asFile), /ENOTDIR|not a directory/i);
    assert.throws(() => resolveRecordingPath(root, "../secret.webm"), /not allowed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
