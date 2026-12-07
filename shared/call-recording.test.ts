import assert from "node:assert/strict";
import test from "node:test";
import {
  captureNotice,
  chooseCapture,
  initialRecorderState,
  isRecordingFileName,
  recordingFileName,
  savedRecordingNote,
  startRecording,
  stopRecording,
} from "./call-recording";

const STARTED = Date.UTC(2026, 11, 6, 21, 39, 0, 7);

test("names a recording from the remote party and the start time", () => {
  const name = recordingFileName("+1 (555) 010-0", STARTED, "both");
  assert.equal(name, "20261206-213900-007-both-+1-555-010-0.webm");
  assert.equal(isRecordingFileName(name), true);
  assert.equal(savedRecordingNote(name), "Both sides");
});

test("drops path characters from the file name", () => {
  const name = recordingFileName("../etc/passwd", STARTED, "local");
  assert.equal(name, "20261206-213900-007-local-etc-passwd.webm");
  assert.equal(recordingFileName("***", STARTED, "remote"), "20261206-213900-007-remote-unknown.webm");
  assert.equal(isRecordingFileName("../secret.webm"), false);
  assert.equal(isRecordingFileName("20261206-213900-007-local-etc/passwd.webm"), false);
});

test("starts and stops a recording without changing the file name", () => {
  const idle = initialRecorderState();
  const started = startRecording(idle, {
    callId: "call-1",
    remoteNumber: "1002",
    startedAt: STARTED,
    streams: { local: true, remote: true },
  });
  assert.equal(idle.phase, "idle");
  assert.equal(started.phase, "recording");
  assert.equal(started.session.capture, "both");
  assert.equal(started.session.fileName, recordingFileName("1002", STARTED, "both"));
  assert.equal(captureNotice(started.session.capture), "Recording both sides.");

  const stopped = stopRecording(started, STARTED + 1500);
  assert.equal(started.phase, "recording");
  assert.equal(stopped.state.phase, "idle");
  assert.equal(stopped.state.session, null);
  assert.equal(stopped.recording.fileName, started.session.fileName);
  assert.equal(stopped.recording.stoppedAt, STARTED + 1500);
  assert.equal(stopped.recording.callId, "call-1");
});

test("records the microphone only when remote audio is missing", () => {
  assert.equal(chooseCapture({ local: true, remote: false }), "local");
  const started = startRecording(initialRecorderState(), {
    callId: "call-2",
    remoteNumber: "1003",
    startedAt: STARTED,
    streams: { local: true, remote: false },
  });
  assert.equal(started.phase, "recording");
  assert.equal(started.session.capture, "local");
  assert.equal(started.session.fileName, recordingFileName("1003", STARTED, "local"));
  assert.equal(captureNotice("local"), "Recording microphone only. Remote audio is not available.");
  assert.equal(savedRecordingNote(started.session.fileName), "Microphone only");
});

test("records remote audio only when the microphone is missing", () => {
  assert.equal(chooseCapture({ local: false, remote: true }), "remote");
  const started = startRecording(initialRecorderState(), {
    callId: "call-3",
    remoteNumber: "1004",
    startedAt: STARTED,
    streams: { local: false, remote: true },
  });
  assert.equal(started.phase, "recording");
  assert.equal(started.session.capture, "remote");
  assert.match(captureNotice("remote"), /remote audio only/i);
});

test("refuses to start without audio, twice, or with a blank call", () => {
  const idle = initialRecorderState();
  assert.equal(chooseCapture({ local: false, remote: false }), null);
  assert.throws(
    () => startRecording(idle, { callId: "call-1", remoteNumber: "1002", startedAt: STARTED, streams: { local: false, remote: false } }),
    /No audio is available/,
  );
  assert.throws(
    () => startRecording(idle, { callId: "  ", remoteNumber: "1002", startedAt: STARTED, streams: { local: true, remote: true } }),
    /Recording needs a call/,
  );
  const started = startRecording(idle, {
    callId: "call-1",
    remoteNumber: "1002",
    startedAt: STARTED,
    streams: { local: true, remote: true },
  });
  assert.throws(
    () => startRecording(started, { callId: "call-9", remoteNumber: "1009", startedAt: STARTED + 1, streams: { local: true, remote: true } }),
    /already in progress/,
  );
  assert.equal(started.phase, "recording");
  assert.equal(started.session.callId, "call-1");
});

test("refuses to stop when idle or before the recording started", () => {
  assert.throws(() => stopRecording(initialRecorderState(), STARTED), /no recording to stop/i);
  const started = startRecording(initialRecorderState(), {
    callId: "call-1",
    remoteNumber: "1002",
    startedAt: STARTED,
    streams: { local: true, remote: false },
  });
  assert.throws(() => stopRecording(started, STARTED - 1), /before it started/);
  assert.equal(started.phase, "recording");
});
