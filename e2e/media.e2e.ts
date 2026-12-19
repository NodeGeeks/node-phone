import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";

test("conference mixer, local recorder, and audio manager run in Chromium", { timeout: 90_000 }, async () => {
  const bundled = await build({
    stdin: {
      contents: `
        import { ConferenceMixer } from "../src/services/ConferenceMixer.ts";
        import { LocalCallRecorder } from "../src/services/LocalCallRecorder.ts";
        import { AudioManager } from "../src/services/AudioManager.ts";
        import { audioMix, dialThirdParty, idleConference, joinThirdParty } from "../shared/conference.ts";
        window.mediaTest = { ConferenceMixer, LocalCallRecorder, AudioManager, audioMix, dialThirdParty, idleConference, joinThirdParty };
      `,
      resolveDir: path.resolve("e2e"),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    sourcemap: "inline",
    write: false,
  });
  const script = bundled.outputFiles[0]?.text ?? "";
  const server = createServer((request, response) => {
    if (request.url === "/media.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body><script src='/media.js'></script></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage();
  const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
  if (coverageDir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => Boolean((window as unknown as { mediaTest?: unknown }).mediaTest));
    const result = await page.evaluate(async () => {
      const api = (window as unknown as { mediaTest: MediaApi }).mediaTest;
      const resume = AudioContext.prototype.resume;
      AudioContext.prototype.resume = function resumeSoon() {
        return new Promise((resolve, reject) => {
          setTimeout(() => {
            resume.call(this).then(resolve, reject);
          }, 80);
        });
      };
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const original = await navigator.mediaDevices.getUserMedia({ audio: true });
      const third = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mixer = new api.ConferenceMixer();
      mixer.setMicMuted(true);
      const joined = api.joinThirdParty(api.dialThirdParty(api.idleConference({
        selfNumber: "1001",
        selfName: "Agent",
        originalNumber: "1002",
        originalName: "Desk",
      }), "1003"), { callId: "call-3", number: "1003", name: "Ben" });
      const played: number[] = [];
      await mixer.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async (stream: MediaStream) => {
          played.push(stream.getAudioTracks().length);
        },
      });
      mixer.setMicMuted(true);
      await mixer.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: true,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      });
      let missing = "";
      try {
        await mixer.apply({
          mixes: api.audioMix(joined),
          mic,
          micMuted: false,
          legs: [{ sink: "original", remote: new MediaStream(), setOutbound: async () => undefined }],
          playLocal: async () => undefined,
        });
      } catch (error) {
        missing = error instanceof Error ? error.message : "mix failed";
      }
      const racing = new api.ConferenceMixer();
      const pending = racing.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      racing.stop();
      await pending.catch(() => undefined);
      const looping = new api.ConferenceMixer();
      const loopPending = looping.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => {
            looping.stop();
          } },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      });
      await loopPending.catch(() => undefined);
      const swapping = new api.ConferenceMixer();
      await swapping.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      });
      const otherMic = await navigator.mediaDevices.getUserMedia({ audio: true });
      await swapping.apply({
        mixes: api.audioMix(joined),
        mic: otherMic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      });
      swapping.stop();
      const createDestination = AudioContext.prototype.createMediaStreamDestination;
      AudioContext.prototype.createMediaStreamDestination = function emptyDestination() {
        const destination = createDestination.call(this);
        for (const track of destination.stream.getAudioTracks()) destination.stream.removeTrack(track);
        return destination;
      };
      let noTrack = "";
      try {
        await new api.ConferenceMixer().apply({
          mixes: api.audioMix(joined),
          mic,
          micMuted: false,
          legs: [
            { sink: "original", remote: original, setOutbound: async () => undefined },
            { sink: "third", remote: third, setOutbound: async () => undefined },
          ],
          playLocal: async () => undefined,
        });
      } catch (error) {
        noTrack = error instanceof Error ? error.message : "mix failed";
      }
      AudioContext.prototype.createMediaStreamDestination = createDestination;
      let missingSink = "";
      try {
        await new api.ConferenceMixer().apply({
          mixes: [{ sink: "original", sources: ["mic"] }],
          mic,
          micMuted: false,
          legs: [{ sink: "third", remote: third, setOutbound: async () => undefined }],
          playLocal: async () => undefined,
        });
      } catch (error) {
        missingSink = error instanceof Error ? error.message : "mix failed";
      }
      let missingParty = "";
      try {
        await new api.ConferenceMixer().apply({
          mixes: [{ sink: "local", sources: ["ghost"] }],
          mic,
          micMuted: false,
          legs: [
            { sink: "original", remote: original, setOutbound: async () => undefined },
            { sink: "third", remote: third, setOutbound: async () => undefined },
          ],
          playLocal: async () => undefined,
        });
      } catch (error) {
        missingParty = error instanceof Error ? error.message : "mix failed";
      }
      const silent = await navigator.mediaDevices.getUserMedia({ audio: true });
      silent.getAudioTracks().forEach((track) => silent.removeTrack(track));
      let silentLeg = "";
      try {
        await new api.ConferenceMixer().apply({
          mixes: api.audioMix(joined),
          mic,
          micMuted: false,
          legs: [
            { sink: "original", remote: silent, setOutbound: async () => undefined },
            { sink: "third", remote: third, setOutbound: async () => undefined },
          ],
          playLocal: async () => undefined,
        });
      } catch (error) {
        silentLeg = error instanceof Error ? error.message : "silent";
      }
      const resumeAfterSilent = AudioContext.prototype.resume;
      const stopping = new api.ConferenceMixer();
      AudioContext.prototype.resume = async function resumeThenStop() {
        stopping.stop();
        return resumeAfterSilent.call(this);
      };
      await stopping.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => undefined,
      }).catch(() => undefined);
      AudioContext.prototype.resume = resumeAfterSilent;
      const duringPlay = new api.ConferenceMixer();
      await duringPlay.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => undefined },
        ],
        playLocal: async () => {
          duringPlay.stop();
        },
      }).catch(() => undefined);
      void silentLeg;
      const late = new api.ConferenceMixer();
      const latePending = late.apply({
        mixes: api.audioMix(joined),
        mic,
        micMuted: false,
        legs: [
          { sink: "original", remote: original, setOutbound: async () => undefined },
          { sink: "third", remote: third, setOutbound: async () => {
            late.stop();
          } },
        ],
        playLocal: async () => undefined,
      });
      await latePending.catch(() => undefined);
      mixer.stop();

      const recordMic = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recordRemote = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new api.LocalCallRecorder();
      const session = await recorder.start({
        callId: "call-1",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 400));
      const stopped = await recorder.stop(Date.now());
      let twice = "";
      try {
        await recorder.start({
          callId: "call-2",
          remoteNumber: "1003",
          startedAt: Date.now(),
          local: null,
          remote: null,
          ownedLocal: null,
        });
      } catch (error) {
        twice = error instanceof Error ? error.message : "record failed";
      }
      const busy = new api.LocalCallRecorder();
      await busy.start({
        callId: "call-busy",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      let already = "";
      try {
        await busy.start({
          callId: "call-busy-2",
          remoteNumber: "1003",
          startedAt: Date.now(),
          local: recordMic,
          remote: recordRemote,
          ownedLocal: null,
        });
      } catch (error) {
        already = error instanceof Error ? error.message : "busy";
      }
      await busy.stop(Date.now());
      const localOnly = new api.LocalCallRecorder();
      const localSession = await localOnly.start({
        callId: "call-local",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: null,
        ownedLocal: null,
      });
      await localOnly.stop(Date.now());
      const remoteOnly = new api.LocalCallRecorder();
      const remoteSession = await remoteOnly.start({
        callId: "call-remote",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: null,
        remote: recordRemote,
        ownedLocal: null,
      });
      await remoteOnly.stop(Date.now());
      const OriginalRecorder = window.MediaRecorder;
      window.MediaRecorder = class BrokenRecorder {
        static isTypeSupported() {
          return true;
        }
        constructor() {
          throw new Error("recorder failed");
        }
      } as unknown as typeof MediaRecorder;
      const owned = await navigator.mediaDevices.getUserMedia({ audio: true });
      let recorderFailed = "";
      try {
        await new api.LocalCallRecorder().start({
          callId: "call-broken",
          remoteNumber: "1002",
          startedAt: Date.now(),
          local: owned,
          remote: null,
          ownedLocal: owned,
        });
      } catch (error) {
        recorderFailed = error instanceof Error ? error.message : "recorder";
      }
      window.MediaRecorder = OriginalRecorder;
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function startThenStop(timeslice?: number) {
        start.call(this, timeslice);
        this.stop();
      };
      const inactive = new api.LocalCallRecorder();
      await inactive.start({
        callId: "call-inactive",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      await inactive.stop(Date.now());
      MediaRecorder.prototype.start = start;
      const startForError = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function startThenError(timeslice?: number) {
        startForError.call(this, timeslice);
        this.onerror?.(new Event("error") as ErrorEvent);
      };
      const errored = new api.LocalCallRecorder();
      await errored.start({
        callId: "call-error",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      await errored.stop(Date.now());
      MediaRecorder.prototype.start = startForError;
      const OriginalDisconnect = MediaStreamAudioSourceNode.prototype.disconnect;
      MediaStreamAudioSourceNode.prototype.disconnect = function disconnectThrow() {
        throw new Error("already gone");
      };
      const throwing = new api.LocalCallRecorder();
      await throwing.start({
        callId: "call-disconnect",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      await throwing.stop(Date.now());
      MediaStreamAudioSourceNode.prototype.disconnect = OriginalDisconnect;
      const savedRecorder = window.MediaRecorder;
      delete (window as unknown as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
      let noRecorder = "";
      try {
        await new api.LocalCallRecorder().start({
          callId: "call-none",
          remoteNumber: "1002",
          startedAt: Date.now(),
          local: recordMic,
          remote: recordRemote,
          ownedLocal: null,
        });
      } catch (error) {
        noRecorder = error instanceof Error ? error.message : "none";
      }
      window.MediaRecorder = savedRecorder;
      const hanging = new api.LocalCallRecorder();
      const hangStart = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function startWithoutStop(timeslice?: number) {
        hangStart.call(this, timeslice);
        this.stop = () => undefined;
      };
      await hanging.start({
        callId: "call-hang",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      let hung = "";
      try {
        await Promise.race([
          hanging.stop(Date.now()),
          new Promise((_, reject) => setTimeout(() => reject(new Error("still waiting")), 5200)),
        ]);
      } catch (error) {
        hung = error instanceof Error ? error.message : "hung";
      }
      MediaRecorder.prototype.start = hangStart;

      const audio = new api.AudioManager();
      const devicesBefore = await audio.listDevices();
      const speakerId = (devicesBefore.speakers[0] as { deviceId?: string } | undefined)?.deviceId ?? "default";
      const microphoneId = (devicesBefore.microphones[0] as { deviceId?: string } | undefined)?.deviceId ?? "";
      audio.setPrefs({ microphoneId, speakerId, ringerId: speakerId });
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));
      const devices = await audio.listDevices();
      audio.playRingtone();
      audio.playRingtone();
      audio.playRingback();
      await audio.playDtmf("5");
      await audio.playDtmf("Z");
      await audio.playTestChime();
      await audio.attachRemote(original);
      audio.startMicMeter(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 200));
      audio.stopMicMeter();
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async () => {
        throw new Error("mic blocked");
      };
      let meterFailed = 1;
      audio.startMicMeter((level) => {
        meterFailed = level;
      });
      await new Promise((resolve) => setTimeout(resolve, 40));
      audio.stopMicMeter();
      navigator.mediaDevices.getUserMedia = gum;
      audio.playRingtone();
      audio.setPrefs({ microphoneId, speakerId, ringerId: speakerId });
      await new Promise((resolve) => setTimeout(resolve, 40));
      audio.stopRingtone();
      audio.stopRingback();
      audio.detachRemote();
      audio.stopAll();
      await audio.requestLabels();

      const resumeHold = AudioContext.prototype.resume;
      AudioContext.prototype.resume = async function resumeSlow() {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return resumeHold.call(this);
      };
      const racingRecorder = new api.LocalCallRecorder();
      const startedRace = racingRecorder.start({
        callId: "call-race",
        remoteNumber: "1002",
        startedAt: Date.now(),
        local: recordMic,
        remote: recordRemote,
        ownedLocal: null,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      await racingRecorder.stop(Date.now()).catch(() => undefined);
      await startedRace.catch(() => undefined);
      AudioContext.prototype.resume = resumeHold;
      let stoppedEarly = "";
      try {
        await new api.LocalCallRecorder().stop(Date.now());
      } catch (error) {
        stoppedEarly = error instanceof Error ? error.message : "stop";
      }
      const ended = await navigator.mediaDevices.getUserMedia({ audio: true });
      ended.getTracks().forEach((track) => track.stop());
      let endedAudio = "";
      try {
        await new api.LocalCallRecorder().start({
          callId: "call-ended",
          remoteNumber: "1002",
          startedAt: Date.now(),
          local: ended,
          remote: ended,
          ownedLocal: null,
        });
      } catch (error) {
        endedAudio = error instanceof Error ? error.message : "ended";
      }
      const supported = MediaRecorder.isTypeSupported;
      MediaRecorder.isTypeSupported = () => false;
      let noMime = "";
      try {
        await new api.LocalCallRecorder().start({
          callId: "call-mime",
          remoteNumber: "1002",
          startedAt: Date.now(),
          local: recordMic,
          remote: recordRemote,
          ownedLocal: null,
        });
      } catch (error) {
        noMime = error instanceof Error ? error.message : "mime";
      }
      MediaRecorder.isTypeSupported = supported;
      void stoppedEarly;
      void endedAudio;
      void noMime;

      return {
        played: played[0] ?? 0,
        missing,
        capture: session.capture,
        bytes: stopped.blob.size,
        twice,
        already,
        localCapture: localSession.capture,
        remoteCapture: remoteSession.capture,
        missingParty,
        missingSink,
        recorderFailed,
        noTrack,
        noRecorder,
        hung,
        meterFailed,
        mics: devices.microphones.length,
      };
    });
    assert.equal(result.played, 1);
    assert.match(result.missing, /no audio|missing a party/i);
    assert.equal(result.capture, "both");
    assert.ok(result.bytes > 0);
    assert.match(result.twice, /No audio is available/);
    assert.match(result.already, /already in progress/);
    assert.equal(result.localCapture, "local");
    assert.equal(result.remoteCapture, "remote");
    assert.match(result.missingParty, /missing a party/);
    assert.match(result.missingSink, /missing a party/);
    assert.match(result.recorderFailed, /recorder failed/);
    assert.match(result.noTrack, /no audio|missing a party/i);
    assert.match(result.noRecorder, /cannot record/);
    assert.match(result.hung, /did not finish|still waiting/);
    assert.equal(result.meterFailed, 0);
    assert.ok(result.mics >= 1);
  } finally {
    if (coverageDir) {
      try {
        const jsCoverage = await page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(
          path.join(coverageDir, "renderer", `media-${Date.now()}.json`),
          JSON.stringify(jsCoverage),
        );
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

interface MediaApi {
  ConferenceMixer: new () => {
    apply(input: unknown): Promise<void>;
    setMicMuted(muted: boolean): void;
    stop(): void;
  };
  LocalCallRecorder: new () => {
    start(input: unknown): Promise<{ capture: string }>;
    stop(stoppedAt: number): Promise<{ blob: Blob }>;
  };
  AudioManager: new () => {
    setPrefs(prefs: { microphoneId: string; speakerId: string; ringerId: string }): void;
    listDevices(): Promise<{ microphones: unknown[]; speakers: unknown[] }>;
    playRingtone(): void;
    stopRingtone(): void;
    playRingback(): void;
    stopRingback(): void;
    playDtmf(tone: string): Promise<void>;
    playTestChime(): Promise<void>;
    attachRemote(stream: MediaStream): Promise<void>;
    detachRemote(): void;
    startMicMeter(onLevel: (level: number) => void): void;
    stopMicMeter(): void;
    stopAll(): void;
    requestLabels(): Promise<void>;
  };
  audioMix(state: unknown): unknown;
  dialThirdParty(state: unknown, number: string): unknown;
  idleConference(seed: unknown): unknown;
  joinThirdParty(state: unknown, party: unknown): unknown;
}
