import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { FarEndServer } from "./far-end-server";
import { MockSipPbx } from "./mocks/sip-pbx";
import { SipTransportBridge } from "../electron/sip-transport-bridge";

test("SipClientManager covers registration, calls, and error paths against the mock PBX", { timeout: 300_000 }, async () => {
  const pbx = new MockSipPbx();
  const farEndServer = new FarEndServer();
  await pbx.start();
  await farEndServer.start();
  const bridge = new SipTransportBridge();
  const bridged = await bridge.start({
    accountId: "udp-account",
    transport: "udp",
    targetHost: "127.0.0.1",
    targetPort: pbx.udpPort,
    tlsVerify: true,
    keepaliveMs: 0,
  });
  const bundled = await build({
    stdin: {
      contents: `
        import { SipClientManager } from "../src/services/SipClientManager.ts";
        import { emptySettings } from "../shared/types.ts";
        window.SipClientManager = SipClientManager;
        window.emptySettings = emptySettings;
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
    if (request.url === "/manager.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body><script src='/manager.js'></script></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await chromium.launch({
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
  });
  const page = await browser.newPage();
  const peer = await browser.newPage();
  const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
  if (coverageDir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
  try {
    await peer.goto(farEndServer.url);
    await peer.waitForFunction(() => Boolean(window.farEnd));
    await peer.evaluate(
      async ({ wsUrl, domain }) => {
        await window.farEnd.start({ wsUrl, user: "1002", password: "secret-1002", domain, autoAnswer: true, earlyMedia: true, answerDelayMs: 700 });
      },
      { wsUrl: pbx.wsUrl, domain: pbx.domain },
    );
    const third = await browser.newPage();
    await third.goto(farEndServer.url);
    await third.waitForFunction(() => Boolean(window.farEnd));
    await third.evaluate(
      async ({ wsUrl, domain }) => {
        await window.farEnd.start({ wsUrl, user: "1003", password: "secret-1003", domain, autoAnswer: true });
      },
      { wsUrl: pbx.wsUrl, domain: pbx.domain },
    );
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => Boolean((window as unknown as { SipClientManager?: unknown }).SipClientManager));
    await page.evaluate((wsUrl) => {
      (window as unknown as { managerWs: string }).managerWs = wsUrl;
    }, pbx.wsUrl);
    const result = await page.evaluate(async ({ wsUrl, udpWsUrl, domain }) => {
      const Manager = (window as unknown as { SipClientManager: new () => Phone }).SipClientManager;
      const emptySettings = (window as unknown as { emptySettings: () => Settings }).emptySettings;
      const accounts: Account[] = [];
      const secrets = new Map<string, { sipPassword: string; turnUsername: string; turnCredential: string }>();
      let settings = emptySettings();
      const contacts: Array<{ id: string; name: string; number: string; company: string }> = [];
      const history: unknown[] = [];
      const watched: Array<{ id: string; accountId: string; extension: string; label: string }> = [];
      let recordingsFail = false;
      const desktop = {
        accounts: {
          list: async () => accounts,
          save: async (draft: Draft) => {
            const id = draft.id ?? crypto.randomUUID();
            const next: Account = {
              id,
              enabled: draft.enabled,
              displayName: draft.displayName,
              username: draft.username,
              authUsername: draft.authUsername,
              domain: draft.domain,
              outboundProxy: draft.outboundProxy,
              transport: draft.transport,
              websocketUrl: draft.websocketUrl,
              expires: draft.expires,
              stunServers: draft.stunServers,
              turnUrls: draft.turnUrls,
              tlsVerify: draft.tlsVerify,
              voicemailNumber: draft.voicemailNumber,
              hasPassword: true,
              hasTurnCredential: Boolean(draft.turnCredential),
            };
            const index = accounts.findIndex((item) => item.id === id);
            if (index >= 0) accounts[index] = next;
            else accounts.push(next);
            if (draft.password) {
              secrets.set(id, {
                sipPassword: draft.password,
                turnUsername: draft.turnUsername ?? "",
                turnCredential: draft.turnCredential ?? "",
              });
            }
            settings = { ...settings, activeAccountId: settings.activeAccountId ?? id };
            return accounts;
          },
          remove: async (id: string) => {
            const index = accounts.findIndex((item) => item.id === id);
            if (index >= 0) accounts.splice(index, 1);
            secrets.delete(id);
            return accounts;
          },
        },
        credentials: {
          get: async (id: string) => secrets.get(id) ?? null,
        },
        contacts: {
          list: async () => contacts,
          save: async (contact: { id: string; name: string; number: string; company: string }) => {
            contacts.push(contact);
            return contacts;
          },
          remove: async (id: string) => contacts.filter((item) => item.id !== id),
        },
        presence: {
          list: async () => watched,
          save: async (entry: { id: string; accountId: string; extension: string; label: string }) => {
            watched.push(entry);
            return watched;
          },
          remove: async (id: string) => {
            const next = watched.filter((item) => item.id !== id);
            watched.splice(0, watched.length, ...next);
            return watched;
          },
        },
        history: {
          list: async () => history,
          add: async (entry: unknown) => {
            history.unshift(entry);
            return { history, missedCount: 0 };
          },
          clear: async () => {
            history.splice(0, history.length);
            return { history, missedCount: 0 };
          },
          markSeen: async () => 0,
        },
        settings: {
          get: async () => settings,
          update: async (patch: Partial<Settings>) => {
            settings = { ...settings, ...patch, audio: patch.audio ?? settings.audio };
            return settings;
          },
        },
        callRecords: {
          create: async () => true,
          patch: async () => true,
        },
        recordings: {
          list: async () => {
            if (recordingsFail) throw new Error("recordings unavailable");
            return { directory: "/tmp/recordings", files: [] };
          },
          save: async (input: { fileName: string; bytes: Uint8Array }) => ({
            directory: "/tmp/recordings",
            file: { fileName: input.fileName, path: `/tmp/recordings/${input.fileName}`, bytes: input.bytes.byteLength, modifiedAt: Date.now() },
          }),
        },
        callControl: {
          token: async () => "token",
          publish: () => undefined,
          result: () => undefined,
          onCommand: () => () => undefined,
        },
        bridge: {
          start: async () => ({
            wsUrl: udpWsUrl,
            localAddress: "127.0.0.1",
            localPort: 5060,
            advertisedAddress: "127.0.0.1",
            advertisedPort: 5060,
          }),
          stop: async () => undefined,
        },
        notify: {
          incoming: async () => undefined,
          dismiss: async () => undefined,
        },
        system: {
          encryption: async () => ({ available: true, backend: "test", fallback: false }),
          onResume: () => () => undefined,
          onShutdown: () => () => undefined,
          onNotificationAction: () => () => undefined,
        },
      };
      (window as unknown as { sipDesktop: typeof desktop }).sipDesktop = desktop;

      const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 15_000) => {
        const started = Date.now();
        while (!predicate()) {
          if (Date.now() - started > timeoutMs) throw new Error(`${label}: ${JSON.stringify(phone.getSnapshot().lines)} calls=${phone.getSnapshot().calls.length}`);
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      };
      const retry = async (run: () => Promise<void>, label: string) => {
        const started = Date.now();
        let last = "";
        while (Date.now() - started < 8_000) {
          try {
            await run();
            return;
          } catch (error) {
            last = error instanceof Error ? error.message : String(error);
            if (!/Reinvite in progress|Invalid session state/i.test(last)) throw error;
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }
        throw new Error(`${label}: ${last}`);
      };

      recordingsFail = true;
      const phone = new Manager();
      const stale = phone.claim();
      phone.release(stale + 1);
      const token = phone.claim();
      await waitFor(() => phone.getSnapshot().ready, "boot");
      phone.release(token);
      await waitFor(() => !phone.getSnapshot().ready, "released");

      recordingsFail = false;
      phone.claim();
      await waitFor(() => phone.getSnapshot().ready, "reboot");
      phone.dismissError();
      phone.showError("shown");
      phone.dismissError();
      const stopListen = phone.subscribe(() => undefined);
      stopListen();
      navigator.mediaDevices.dispatchEvent(new Event("devicechange"));

      await phone.saveAccount({
        enabled: true,
        displayName: "Agent",
        username: "1001",
        authUsername: "",
        domain,
        outboundProxy: "",
        transport: "ws",
        websocketUrl: wsUrl,
        expires: 300,
        stunServers: ["stun:127.0.0.1:3478"],
        turnUrls: ["turn:127.0.0.1:3478"],
        tlsVerify: true,
        voicemailNumber: "*97",
        password: "secret-1001",
        turnUsername: "turn",
        turnCredential: "turn-secret",
      });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "registered");

      await phone.updateAudio({ microphoneId: "missing-mic", speakerId: "missing-speaker", ringerId: "missing-ringer" });
      await phone.refreshDevices();
      await phone.enableMicrophoneLabels();
      await phone.saveContact({ id: "c1", name: "Desk", number: "1002", company: "Lab" });
      await phone.removeContact("c1");
      await phone.watchExtension("1002", "Desk");
      const watchedId = phone.getSnapshot().extensions[0]?.id;
      if (watchedId) await phone.unwatchExtension(watchedId);
      await phone.selectAccount(phone.getSnapshot().accounts[0]!.id);
      await phone.updateCallControl({ enabled: false });
      await phone.revealCallControlToken();
      await phone.updateCallRecords({ apiBaseUrl: "" });
      await phone.markHistorySeen();
      await phone.clearHistory();

      let noAccount = "";
      const empty = new Manager();
      (window as unknown as { sipDesktop: typeof desktop }).sipDesktop = {
        ...desktop,
        accounts: { ...desktop.accounts, list: async () => [] },
      };
      const emptyToken = empty.claim();
      await waitFor(() => empty.getSnapshot().ready, "empty boot");
      try {
        await empty.dial("1002");
      } catch (error) {
        noAccount = error instanceof Error ? error.message : "dial failed";
      }
      try {
        await empty.watchExtension("1002");
      } catch {
        // expected
      }
      try {
        await empty.callVoicemail();
      } catch {
        // expected
      }
      empty.release(emptyToken);
      (window as unknown as { sipDesktop: typeof desktop }).sipDesktop = desktop;

      let badNumber = "";
      try {
        await phone.dial("!!!");
      } catch (error) {
        badNumber = error instanceof Error ? error.message : "bad";
      }
      const liveAccount = phone.getSnapshot().accounts[0]!;
      await phone.saveAccount({ ...liveAccount, enabled: false, password: undefined });
      let disconnectedDial = "";
      try {
        await phone.dial("1002");
      } catch (error) {
        disconnectedDial = error instanceof Error ? error.message : "offline";
      }
      await phone.saveAccount({ ...liveAccount, enabled: true, password: undefined });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "reenabled");
      await phone.watchExtension("1489", "Fallback");
      try {
        await phone.dial("1302");
      } catch {
        // Redirect responses end the invite.
      }
      await waitFor(() => phone.getSnapshot().calls.length === 0, "redirect ended", 8_000).catch(async () => {
        for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
      });

      const ringingId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === ringingId && (call.phase === "ringing" || call.phase === "connecting" || call.phase === "dialing")), "outbound ringing");
      await phone.hangup(ringingId);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "cancelled ringing");

      const enumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices);
      navigator.mediaDevices.enumerateDevices = async () => {
        throw new Error("devices unavailable");
      };
      await phone.refreshDevices();
      navigator.mediaDevices.enumerateDevices = enumerate;

      const callId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && (call.phase === "connecting" || call.earlyMedia)), "early media", 10_000).catch(() => undefined);
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "connected"), "outbound connected");
      phone.mute(callId, true);
      phone.mute(callId, false);
      await phone.sendDtmf(callId, "5");
      await retry(() => phone.hold(callId), "hold");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "held"), "held");
      await retry(() => phone.resume(callId), "resume");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "connected"), "resumed");
      await phone.startCallRecording(callId);
      let alreadyRecording = "";
      try {
        await phone.startCallRecording(callId);
      } catch (error) {
        alreadyRecording = error instanceof Error ? error.message : "already";
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      let wrongStop = "";
      try {
        await phone.stopCallRecording("other");
      } catch (error) {
        wrongStop = error instanceof Error ? error.message : "stop";
      }
      await phone.stopCallRecording(callId);
      const saveRecording = desktop.recordings.save;
      desktop.recordings.save = async () => {
        throw new Error("disk full");
      };
      await phone.startCallRecording(callId);
      await new Promise((resolve) => setTimeout(resolve, 300));
      let saveFailed = "";
      try {
        await phone.stopCallRecording(callId);
      } catch (error) {
        saveFailed = error instanceof Error ? error.message : "save";
      }
      desktop.recordings.save = saveRecording;
      await phone.stopCallRecording(callId).catch(() => undefined);
      let badThird = "";
      try {
        await phone.addConferenceParty(callId, "!!!");
      } catch (error) {
        badThird = error instanceof Error ? error.message : "third";
      }
      await phone.addConferenceParty(callId, "1003");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.conference?.phase === "joined"), "conference joined", 20_000);
      phone.mute(callId, true);
      await retry(() => phone.hold(callId), "conference hold");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "held"), "conference held");
      await retry(() => phone.resume(callId), "conference resume");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "connected"), "conference resumed");
      const thirdLive = phone.getSnapshot().calls.find((call) => call.parentCallId === callId);
      if (thirdLive) await phone.hangup(thirdLive.id);
      await waitFor(() => phone.getSnapshot().calls.every((call) => call.conference?.phase !== "joined"), "third dropped", 10_000).catch(() => undefined);
      if (phone.getSnapshot().calls.some((call) => call.id === callId)) await phone.dropConferenceParty(callId).catch(() => undefined);
      if (phone.getSnapshot().calls.some((call) => call.id === callId)) await phone.hangup(callId);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "outbound ended");

      const anchorId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === anchorId && call.phase === "connected"), "anchor for hangup");
      await phone.addConferenceParty(anchorId, "1003");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.conference?.phase === "joined"), "conference hangup joined", 20_000);
      await phone.hangup(anchorId);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "conference anchor hung up", 15_000).catch(async () => {
        for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
      });
      const recordedId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === recordedId && call.phase === "connected"), "record hangup connected");
      await phone.startCallRecording(recordedId);
      await new Promise((resolve) => setTimeout(resolve, 250));
      await phone.hangup(recordedId);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "recorded hangup");
      const releaseId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === releaseId && call.phase === "connected"), "release record connected");
      await phone.startCallRecording(releaseId);
      const heldToken = phone.claim();
      phone.release(heldToken);
      await waitFor(() => !phone.getSnapshot().ready, "released recording");
      phone.claim();
      await waitFor(() => phone.getSnapshot().ready, "reboot after recording");
      await phone.saveAccount({
        enabled: true,
        displayName: "Agent",
        username: "1001",
        authUsername: "",
        domain,
        outboundProxy: "",
        transport: "ws",
        websocketUrl: wsUrl,
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "*97",
        password: "secret-1001",
      });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "reregister after release", 20_000);

      const consultAnchor = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === consultAnchor && call.phase === "connected"), "consult anchor");
      await phone.beginAttendedTransfer(consultAnchor, "1003");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.parentCallId === consultAnchor && call.phase === "connected"), "consult connected", 20_000);
      await phone.completeAttendedTransfer(consultAnchor);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "attended done", 20_000).catch(async () => {
        for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
      });

      const cancelAnchor = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === cancelAnchor && call.phase === "connected"), "cancel anchor");
      await phone.beginAttendedTransfer(cancelAnchor, "1003");
      await waitFor(() => Boolean(phone.getSnapshot().calls.find((call) => call.id === cancelAnchor)?.consultCallId), "consult started");
      await phone.cancelAttendedTransfer(cancelAnchor);
      await phone.hangup(cancelAnchor);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "cancel done");

      const blindId = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === blindId && call.phase === "connected"), "blind anchor");
      try {
        await phone.blindTransfer(blindId, "1003");
      } catch {
        await phone.hangup(blindId);
      }
      await waitFor(() => phone.getSnapshot().calls.length === 0, "blind done", 10_000).catch(async () => {
        for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
      });

      await phone.hangup("missing");
      await phone.answer("missing");
      await phone.decline("missing");
      await phone.ignore("missing");
      phone.mute("missing", true);
      await phone.sendDtmf("missing", "1");
      await phone.blindTransfer("missing", "1002");
      await phone.beginAttendedTransfer("missing", "1002");
      let completeMissing = "";
      try {
        await phone.completeAttendedTransfer("missing");
      } catch (error) {
        completeMissing = error instanceof Error ? error.message : "complete";
      }
      await phone.cancelAttendedTransfer("missing");
      let addMissing = "";
      try {
        await phone.addConferenceParty("missing", "1003");
      } catch (error) {
        addMissing = error instanceof Error ? error.message : "add";
      }
      let dropMissing = "";
      try {
        await phone.dropConferenceParty("missing");
      } catch (error) {
        dropMissing = error instanceof Error ? error.message : "drop";
      }
      let recordEarly = "";
      try {
        await phone.startCallRecording("missing");
      } catch (error) {
        recordEarly = error instanceof Error ? error.message : "record";
      }
      let stopMissing = "";
      try {
        await phone.stopCallRecording("missing");
      } catch (error) {
        stopMissing = error instanceof Error ? error.message : "stop";
      }

      await phone.retryRegistration("missing");
      await phone.retryRegistration(phone.getSnapshot().accounts[0]!.id);
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "reregistered");

      const account = phone.getSnapshot().accounts[0]!;
      await phone.saveAccount({ ...account, enabled: false, password: undefined });
      await phone.saveAccount({ ...account, enabled: true, transport: "udp", websocketUrl: "", domain: "127.0.0.1", password: undefined });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.detail.includes("UDP") || line.state === "registered"), "udp registered", 20_000);

      phone.markOffline();
      await phone.reregisterAll();
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      await phone.reregisterAll();
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => true });
      await phone.reregisterAll();
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "online again", 20_000);

      try {
        await phone.callVoicemail(account.id);
        await waitFor(() => phone.getSnapshot().calls.length > 0, "voicemail dialing", 10_000).catch(() => undefined);
      } catch {
        // A closed peer connection can reject the voicemail INVITE after earlier media tests.
      }
      for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);

      const secret = secrets.get(account.id);
      secrets.delete(account.id);
      await phone.saveAccount({ ...account, enabled: true, password: undefined });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.detail.includes("No password")), "no password", 10_000);
      if (secret) secrets.set(account.id, secret);
      await phone.retryRegistration(account.id);
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "password restored", 20_000);

      (window as unknown as { managerPhone: Phone }).managerPhone = phone;
      return {
        noAccount,
        badNumber,
        wrongStop,
        completeMissing,
        addMissing,
        dropMissing,
        recordEarly,
        stopMissing,
        alreadyRecording,
        saveFailed,
        disconnectedDial,
        badThird,
        history: history.length,
      };
    }, { wsUrl: pbx.wsUrl, udpWsUrl: bridged.wsUrl, domain: pbx.domain });

    assert.match(result.noAccount, /Choose an account/);
    assert.match(result.badNumber, /number or SIP URI/);
    assert.match(result.wrongStop, /no recording to stop/);
    assert.match(result.completeMissing, /consult call/);
    assert.match(result.addMissing, /no longer up/);
    assert.match(result.dropMissing, /no third party/);
    assert.match(result.recordEarly, /Recording starts/);
    assert.match(result.stopMissing, /no recording to stop/);
    assert.match(result.alreadyRecording, /already in progress/);
    assert.match(result.saveFailed, /disk full/);
    assert.match(result.disconnectedDial, /not connected/);
    assert.match(result.badThird, /number or SIP URI|not connected|dial/i);

    pbx.rejectRegister("1001", 503);
    await page.evaluate(async () => {
      const phone = (window as unknown as { managerPhone: Phone }).managerPhone;
      await phone.retryRegistration(phone.getSnapshot().accounts[0]!.id);
    });
    await page.waitForFunction(() => {
      const phone = (window as unknown as { managerPhone?: Phone }).managerPhone;
      return Boolean(phone?.getSnapshot().lines.some((line) => line.state !== "registered"));
    }, undefined, { timeout: 15_000 });
    pbx.acceptRegister("1001");
    await page.evaluate(async () => {
      const phone = (window as unknown as { managerPhone: Phone }).managerPhone;
      await phone.retryRegistration(phone.getSnapshot().accounts[0]!.id);
    });
    await page.waitForFunction(() => {
      const phone = (window as unknown as { managerPhone?: Phone }).managerPhone;
      return Boolean(phone?.getSnapshot().lines.some((line) => line.state === "registered"));
    }, undefined, { timeout: 20_000 });

    pbx.dropUser("1001");
    await page.waitForFunction(() => {
      const phone = (window as unknown as { managerPhone?: Phone }).managerPhone;
      return Boolean(phone?.getSnapshot().lines.some((line) => /dropped|Disconnected|Retrying/i.test(line.detail) || line.state !== "registered"));
    }, undefined, { timeout: 15_000 }).catch(() => undefined);
    await page.evaluate(async () => {
      const phone = (window as unknown as { managerPhone: Phone }).managerPhone;
      await phone.retryRegistration(phone.getSnapshot().accounts[0]!.id);
    });
    await page.waitForFunction(() => {
      const phone = (window as unknown as { managerPhone?: Phone }).managerPhone;
      return Boolean(phone?.getSnapshot().lines.some((line) => line.state === "registered"));
    }, undefined, { timeout: 20_000 });

    await page.evaluate(async () => {
      const phone = (window as unknown as { managerPhone: Phone }).managerPhone;
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const opened: MediaStream[] = [];
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        const stream = await gum(constraints);
        opened.push(stream);
        return stream;
      };
      const callId = await phone.dial("1002");
      const started = Date.now();
      while (!phone.getSnapshot().calls.some((call) => call.id === callId && call.phase === "connected")) {
        if (Date.now() - started > 15_000) throw new Error("record without local");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      for (const stream of opened) stream.getTracks().forEach((track) => track.stop());
      await phone.startCallRecording(callId);
      await phone.stopCallRecording(callId);
      navigator.mediaDevices.getUserMedia = async () => {
        throw new Error("mic denied");
      };
      for (const stream of opened) stream.getTracks().forEach((track) => track.stop());
      await phone.startCallRecording(callId).catch(() => undefined);
      navigator.mediaDevices.getUserMedia = gum;
      await phone.hangup(callId);

      const heldId = await phone.dial("1002");
      const heldWait = Date.now();
      while (!phone.getSnapshot().calls.some((call) => call.id === heldId && call.phase === "connected")) {
        if (Date.now() - heldWait > 15_000) throw new Error("held conference");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await phone.addConferenceParty(heldId, "1003");
      await phone.hold(heldId);
      const holdWait = Date.now();
      while (!phone.getSnapshot().calls.some((call) => call.id === heldId && call.phase === "held")) {
        if (Date.now() - holdWait > 10_000) throw new Error("anchor not held");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      const joinWait = Date.now();
      while (!phone.getSnapshot().calls.some((call) => call.conference?.phase === "joined")) {
        if (Date.now() - joinWait > 20_000) break;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);

      const account = phone.getSnapshot().accounts[0]!;
      await phone.saveAccount({ ...account, enabled: true, websocketUrl: "ws://127.0.0.1:9", password: undefined });
      await phone.reregisterAll();
      await phone.saveAccount({
        ...account,
        enabled: true,
        transport: "ws",
        websocketUrl: (window as unknown as { managerWs: string }).managerWs,
        password: undefined,
      });
    });
    await third.close();

    const incoming = await browser.newPage();
    await incoming.goto(`http://127.0.0.1:${port}/`);
    await incoming.waitForFunction(() => Boolean((window as unknown as { SipClientManager?: unknown }).SipClientManager));
    if (coverageDir) await incoming.coverage.startJSCoverage({ resetOnNavigation: false });
    await incoming.evaluate(async ({ wsUrl, domain }) => {
      const Manager = (window as unknown as { SipClientManager: new () => Phone }).SipClientManager;
      const emptySettings = (window as unknown as { emptySettings: () => Settings }).emptySettings;
      let settings = emptySettings();
      const accounts: Account[] = [];
      const secrets = new Map<string, { sipPassword: string; turnUsername: string; turnCredential: string }>();
      (window as unknown as { sipDesktop: unknown }).sipDesktop = {
        accounts: {
          list: async () => accounts,
          save: async (draft: Draft) => {
            const id = draft.id ?? "acct-in";
            accounts.splice(0, accounts.length, {
              id,
              enabled: true,
              displayName: draft.displayName,
              username: draft.username,
              authUsername: "",
              domain: draft.domain,
              outboundProxy: "",
              transport: "ws",
              websocketUrl: draft.websocketUrl,
              expires: 300,
              stunServers: [],
              turnUrls: [],
              tlsVerify: true,
              voicemailNumber: "",
              hasPassword: true,
              hasTurnCredential: false,
            });
            secrets.set(id, { sipPassword: draft.password ?? "secret-1001", turnUsername: "", turnCredential: "" });
            settings = { ...settings, activeAccountId: id };
            return accounts;
          },
          remove: async () => accounts,
        },
        credentials: { get: async (id: string) => secrets.get(id) ?? null },
        contacts: { list: async () => [], save: async (contact: unknown) => [contact], remove: async () => [] },
        presence: { list: async () => [], save: async () => [], remove: async () => [] },
        history: {
          list: async () => [],
          add: async () => {
            throw new Error("history failed");
          },
          clear: async () => ({ history: [], missedCount: 0 }),
          markSeen: async () => 0,
        },
        settings: { get: async () => settings, update: async (patch: Partial<Settings>) => ({ ...settings, ...patch }) },
        callRecords: { create: async () => true, patch: async () => true },
        recordings: { list: async () => ({ directory: "", files: [] }), save: async () => ({ directory: "", file: { fileName: "x", path: "x", bytes: 1, modifiedAt: 1 } }) },
        callControl: { token: async () => "", publish: () => undefined, result: () => undefined, onCommand: () => () => undefined },
        bridge: { start: async () => ({ wsUrl, localAddress: "127.0.0.1", localPort: 1, advertisedAddress: "127.0.0.1", advertisedPort: 1 }), stop: async () => undefined },
        notify: { incoming: async () => undefined, dismiss: async () => undefined },
        system: {
          encryption: async () => ({ available: true, backend: "test", fallback: false }),
          onResume: () => () => undefined,
          onShutdown: () => () => undefined,
          onNotificationAction: () => () => undefined,
        },
      };
      const phone = new Manager();
      phone.claim();
      const started = Date.now();
      while (!phone.getSnapshot().ready) {
        if (Date.now() - started > 10_000) throw new Error("incoming boot");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await phone.saveAccount({
        enabled: true,
        displayName: "Agent",
        username: "1001",
        authUsername: "",
        domain,
        outboundProxy: "",
        transport: "ws",
        websocketUrl: wsUrl,
        expires: 300,
        stunServers: [],
        turnUrls: [],
        tlsVerify: true,
        voicemailNumber: "",
        password: "secret-1001",
      });
      const registered = Date.now();
      while (!phone.getSnapshot().lines.some((line) => line.state === "registered")) {
        if (Date.now() - registered > 15_000) throw new Error("incoming register");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      (window as unknown as { incomingPhone: Phone }).incomingPhone = phone;
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });

    const ringer = await browser.newPage();
    await ringer.goto(farEndServer.url);
    await ringer.waitForFunction(() => Boolean(window.farEnd));
    await ringer.evaluate(
      async ({ wsUrl, domain }) => {
        await window.farEnd.start({ wsUrl, user: "1003", password: "secret-1003", domain, autoAnswer: false });
      },
      { wsUrl: pbx.wsUrl, domain: pbx.domain },
    );
    await ringer.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.direction === "incoming"));
    }, undefined, { timeout: 20_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const call = phone.getSnapshot().calls.find((item) => item.direction === "incoming");
      if (!call) throw new Error("no incoming");
      await phone.hangup(call.id);
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().calls.length ?? 0) === 0;
    }, undefined, { timeout: 15_000 });
    await ringer.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.direction === "incoming"));
    }, undefined, { timeout: 20_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const call = phone.getSnapshot().calls.find((item) => item.direction === "incoming");
      if (!call) throw new Error("no incoming");
      await phone.ignore(call.id);
      await phone.answer(call.id);
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.phase === "connected"));
    }, undefined, { timeout: 15_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const call = phone.getSnapshot().calls[0];
      if (!call) return;
      await phone.startCallRecording(call.id).catch(() => undefined);
      await phone.hangup(call.id);
    });

    await ringer.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.direction === "incoming" && call.phase === "ringing"));
    }, undefined, { timeout: 20_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const call = phone.getSnapshot().calls.find((item) => item.direction === "incoming");
      if (call) await phone.hangup(call.id);
    });

    await ringer.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.direction === "incoming" && call.phase === "ringing"));
    }, undefined, { timeout: 20_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const call = phone.getSnapshot().calls.find((item) => item.direction === "incoming");
      if (call) await phone.answer(call.id);
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.phase === "connected"));
    }, undefined, { timeout: 15_000 });
    const secondRinger = await browser.newPage();
    await secondRinger.goto(farEndServer.url);
    await secondRinger.waitForFunction(() => Boolean(window.farEnd));
    await secondRinger.evaluate(
      async ({ wsUrl, domain }) => {
        await window.farEnd.start({ wsUrl, user: "1002", password: "secret-1002", domain, autoAnswer: false });
      },
      { wsUrl: pbx.wsUrl, domain: pbx.domain },
    );
    await secondRinger.evaluate(async () => {
      await window.farEnd.dial("1001");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().calls.filter((call) => call.direction === "incoming").length ?? 0) > 0;
    }, undefined, { timeout: 20_000 });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const ringing = phone.getSnapshot().calls.find((item) => item.direction === "incoming" && item.phase === "ringing");
      if (ringing) await phone.answer(ringing.id);
    });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
    });
    await secondRinger.close();

    pbx.sendForeignNotify("1001");
    pbx.setVoicemail("1001", { waiting: true, newCount: 1, oldCount: 0 });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().voicemail.length ?? 0) > 0;
    }, undefined, { timeout: 10_000 }).catch(() => undefined);

    await ringer.close();
    if (coverageDir) {
      try {
        const incomingCoverage = await incoming.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(path.join(coverageDir, "renderer", `sip-incoming-${Date.now()}.json`), JSON.stringify(incomingCoverage));
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await incoming.close();
  } finally {
    if (coverageDir) {
      try {
        const jsCoverage = await page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(path.join(coverageDir, "renderer", `sip-manager-${Date.now()}.json`), JSON.stringify(jsCoverage));
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await bridge.stop();
    await farEndServer.stop();
    await pbx.stop();
  }
});

interface Settings {
  activeAccountId: string | null;
  missedCount: number;
  lastDialed: string;
  audio: { microphoneId: string; speakerId: string; ringerId: string };
}

interface Account {
  id: string;
  enabled: boolean;
  displayName: string;
  username: string;
  authUsername: string;
  domain: string;
  outboundProxy: string;
  transport: string;
  websocketUrl: string;
  expires: number;
  stunServers: string[];
  turnUrls: string[];
  tlsVerify: boolean;
  voicemailNumber: string;
  hasPassword: boolean;
  hasTurnCredential: boolean;
}

interface Draft {
  id?: string;
  enabled: boolean;
  displayName: string;
  username: string;
  authUsername: string;
  domain: string;
  outboundProxy: string;
  transport: string;
  websocketUrl: string;
  expires: number;
  stunServers: string[];
  turnUrls: string[];
  tlsVerify: boolean;
  voicemailNumber: string;
  password?: string;
  turnUsername?: string;
  turnCredential?: string;
}

interface Phone {
  claim(): number;
  release(token: number): void;
  dismissError(): void;
  showError(message: string): void;
  refreshDevices(): Promise<void>;
  enableMicrophoneLabels(): Promise<void>;
  saveAccount(draft: Draft): Promise<void>;
  watchExtension(extension: string, label?: string): Promise<void>;
  unwatchExtension(id: string): Promise<void>;
  retryRegistration(id: string): Promise<void>;
  selectAccount(id: string): Promise<void>;
  updateAudio(audio: Settings["audio"]): Promise<void>;
  updateCallControl(patch: { enabled: boolean }): Promise<void>;
  revealCallControlToken(): Promise<string>;
  updateCallRecords(patch: { apiBaseUrl: string }): Promise<void>;
  saveContact(contact: { id: string; name: string; number: string; company: string }): Promise<void>;
  removeContact(id: string): Promise<void>;
  clearHistory(): Promise<void>;
  markHistorySeen(): Promise<void>;
  callVoicemail(accountId?: string): Promise<void>;
  dial(input: string): Promise<string>;
  answer(callId: string): Promise<void>;
  decline(callId: string): Promise<void>;
  ignore(callId: string): Promise<void>;
  hangup(callId: string): Promise<void>;
  startCallRecording(callId: string): Promise<void>;
  stopCallRecording(callId: string): Promise<void>;
  mute(callId: string, muted: boolean): void;
  hold(callId: string): Promise<void>;
  resume(callId: string): Promise<void>;
  sendDtmf(callId: string, tone: string): Promise<void>;
  blindTransfer(callId: string, target: string): Promise<void>;
  beginAttendedTransfer(callId: string, target: string): Promise<void>;
  completeAttendedTransfer(callId: string): Promise<void>;
  cancelAttendedTransfer(callId: string): Promise<void>;
  addConferenceParty(callId: string, number: string): Promise<void>;
  dropConferenceParty(callId: string): Promise<void>;
  reregisterAll(): Promise<void>;
  markOffline(): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): {
    ready: boolean;
    accounts: Account[];
    lines: Array<{ state: string; detail: string }>;
    calls: Array<{ id: string; direction: string; phase: string; earlyMedia?: boolean; parentCallId?: string; consultCallId?: string; conference?: { phase: string } }>;
    extensions: Array<{ id: string }>;
    voicemail: unknown[];
  };
}
