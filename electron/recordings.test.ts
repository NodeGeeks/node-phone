import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { recordingFileName } from "../shared/call-recording";
import { listCallRecordings, parseRecordingSave, saveCallRecording } from "./recordings";

const STARTED = Date.UTC(2026, 11, 6, 21, 39, 0, 7);

test("saves a recording in the folder and lists it", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "node-phone-rec-"));
  try {
    const fileName = recordingFileName("1002", STARTED, "both");
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const saved = await saveCallRecording(root, fileName, bytes);
    assert.equal(saved.file.fileName, fileName);
    assert.equal(saved.file.bytes, 4);
    assert.equal(saved.directory, path.resolve(root));
    assert.deepEqual(new Uint8Array(await readFile(saved.file.path)), bytes);
    await writeFile(path.join(root, "notes.txt"), "ignore me");
    const listed = await listCallRecordings(root);
    assert.deepEqual(listed.files.map((file) => file.fileName), [fileName]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("lists a folder that does not exist yet", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "node-phone-rec-"));
  await rm(root, { recursive: true, force: true });
  const listed = await listCallRecordings(root);
  assert.equal(listed.directory, path.resolve(root));
  assert.deepEqual(listed.files, []);
});

test("rejects names that leave the recordings folder and empty audio", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "node-phone-rec-"));
  try {
    await assert.rejects(saveCallRecording(root, "../secret.webm", new Uint8Array([1])), /not allowed/);
    await assert.rejects(
      saveCallRecording(root, recordingFileName("1002", STARTED, "local"), new Uint8Array()),
      /empty/,
    );
    assert.throws(() => parseRecordingSave({ fileName: "../secret.webm", bytes: new Uint8Array([1]) }), /not allowed/);
    assert.throws(() => parseRecordingSave({ fileName: recordingFileName("1002", STARTED, "local"), bytes: new Uint8Array() }), /empty/);
    const parsed = parseRecordingSave({
      fileName: recordingFileName("+15551212", STARTED, "local"),
      bytes: new Uint8Array([9]),
    });
    assert.equal(parsed.fileName, "20261206-213900-007-local-+15551212.webm");
    assert.deepEqual(parsed.bytes, new Uint8Array([9]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
