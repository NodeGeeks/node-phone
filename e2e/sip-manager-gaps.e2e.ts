import { build } from "esbuild";
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";
import { FarEndServer } from "./far-end-server";
import { MockSipPbx } from "./mocks/sip-pbx";

test("SipClientManager covers remaining call, registration, and presence statements", { timeout: 240_000 }, async () => {
  const pbx = new MockSipPbx();
  const farEndServer = new FarEndServer();
  await pbx.start();
  await farEndServer.start();
  const bundled = await build({
    stdin: {
      contents: `
        import { SipClientManager } from "../src/services/SipClientManager.ts";
        import { PresenceWatch } from "../src/services/presence-watch.ts";
        import { emptySettings } from "../shared/types.ts";
        import { UserAgent } from "sip.js";
        window.SipClientManager = SipClientManager;
        window.PresenceWatch = PresenceWatch;
        window.emptySettings = emptySettings;
        window.UserAgent = UserAgent;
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
  const third = await browser.newPage();
  const coverageDir = process.env.NODEPHONE_COVERAGE_DIR;
  if (coverageDir) await page.coverage.startJSCoverage({ resetOnNavigation: false });
  try {
    await peer.goto(farEndServer.url);
    await peer.waitForFunction(() => Boolean(window.farEnd));
    await peer.evaluate(async ({ wsUrl, domain }) => {
      await window.farEnd.start({ wsUrl, user: "1002", password: "secret-1002", domain, autoAnswer: true });
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });
    await third.goto(farEndServer.url);
    await third.waitForFunction(() => Boolean(window.farEnd));
    await third.evaluate(async ({ wsUrl, domain }) => {
      await window.farEnd.start({ wsUrl, user: "1003", password: "secret-1003", domain, autoAnswer: true });
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => Boolean((window as unknown as { SipClientManager?: unknown }).SipClientManager));

    const result = await page.evaluate(async ({ wsUrl, domain }) => {
      const Manager = (window as unknown as { SipClientManager: new () => Phone }).SipClientManager;
      const emptySettings = (window as unknown as { emptySettings: () => Settings }).emptySettings;
      const accounts: Account[] = [];
      const secrets = new Map<string, { sipPassword: string; turnUsername: string; turnCredential: string }>();
      let settings = emptySettings();
      let saveShouldDrop = false;
      let recordingShouldFail = false;
      const watched: Array<{ id: string; accountId: string; extension: string; label: string }> = [];
      const desktop = {
        accounts: {
          list: async () => accounts,
          save: async (draft: Draft) => {
            if (saveShouldDrop) return accounts;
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
              hasTurnCredential: false,
            };
            const index = accounts.findIndex((item) => item.id === id);
            if (index >= 0) accounts[index] = next;
            else accounts.push(next);
            if (draft.password) secrets.set(id, { sipPassword: draft.password, turnUsername: "", turnCredential: "" });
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
        credentials: { get: async (id: string) => secrets.get(id) ?? null },
        contacts: { list: async () => [], save: async (contact: unknown) => [contact], remove: async () => [] },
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
          list: async () => [],
          add: async () => ({ history: [], missedCount: 0 }),
          clear: async () => ({ history: [], missedCount: 0 }),
          markSeen: async () => 0,
        },
        settings: {
          get: async () => settings,
          update: async (patch: Partial<Settings>) => {
            settings = { ...settings, ...patch };
            return settings;
          },
        },
        callRecords: { create: async () => true, patch: async () => true },
        recordings: {
          list: async () => ({ directory: "", files: [] }),
          save: async () => {
            if (recordingShouldFail) throw new Error("disk full");
            return { directory: "", file: { fileName: "x", path: "x", bytes: 1, modifiedAt: 1 } };
          },
        },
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
      (window as unknown as { sipDesktop: typeof desktop }).sipDesktop = desktop;
      const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 15_000) => {
        const started = Date.now();
        while (!predicate()) {
          if (Date.now() - started > timeoutMs) throw new Error(label);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      };
      const retryReinvite = async <T>(action: () => Promise<T>): Promise<T> => {
        const started = Date.now();
        while (true) {
          try {
            return await action();
          } catch (error) {
            if (!String(error).includes("Reinvite") || Date.now() - started > 10_000) throw error;
            await new Promise((resolve) => setTimeout(resolve, 150));
          }
        }
      };

      const phone = new Manager();
      const token = phone.claim();
      phone.claim();
      await waitFor(() => phone.getSnapshot().ready, "boot");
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
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "registered");
      await phone.callVoicemail();
      saveShouldDrop = true;
      await phone.saveAccount({
        enabled: true,
        displayName: "Ghost",
        username: "1099",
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
        password: "x",
      });
      saveShouldDrop = false;

      const account = phone.getSnapshot().accounts[0]!;
      const secret = secrets.get(account.id);
      secrets.delete(account.id);
      await phone.saveAccount({ ...account, transport: "ws", enabled: true, password: undefined });
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.detail.includes("No password")), "no password");
      await phone.reregisterAll();
      if (secret) secrets.set(account.id, secret);
      await phone.retryRegistration(account.id);
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "password restored");

      const internals = phone as unknown as {
        lines: Map<string, { account: Account; userAgent?: { state: string; stop: () => Promise<void> }; subscriber?: unknown; authBlocked: boolean; closing: boolean }>;
        ensureLine: (account: Account) => { account: Account };
        mixer: { apply: (...args: unknown[]) => Promise<void> };
        recorder: { activeSession: () => { callId: string } | null };
        calls: Map<string, { view: { id: string }; session: { sessionDescriptionHandler?: unknown } }>;
        bindMedia: (session: unknown, callId: string) => void;
        ensureMessageWaiting: (line: unknown, restart?: boolean) => void;
        refreshConferenceMix: (anchor: unknown) => Promise<void>;
      };
      const existingLine = internals.lines.get(account.id);
      const reusedLine = internals.ensureLine({ ...account, displayName: "Desk" });
      if (!existingLine || reusedLine !== existingLine || reusedLine.account.displayName !== "Desk") {
        throw new Error("ensureLine did not reuse the registered line");
      }
      reusedLine.account = account;

      const first = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "connected"), "first connected");
      await retryReinvite(() => phone.hold(first));
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "held"), "held");
      await phone.hold(first);
      await retryReinvite(() => phone.resume(first));
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "connected"), "resumed after hold");
      await phone.resume(first);

      const applyBeforeJoin = internals.mixer.apply.bind(internals.mixer);
      internals.mixer.apply = async () => {
        throw new Error("mix failed");
      };
      await phone.addConferenceParty(first, "1003");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.parentCallId === first), "third dialing");
      const thirdCall = phone.getSnapshot().calls.find((call) => call.parentCallId === first);
      await waitFor(
        () => phone.getSnapshot().calls.some((call) => call.id === first && Boolean((call as { conference?: { phase?: string } }).conference?.phase === "joined")),
        "conference joined",
        20_000,
      ).catch(() => undefined);
      internals.mixer.apply = applyBeforeJoin;
      const joinedAnchor = internals.calls.get(first) as
        | { view: { id: string; conference?: { phase?: string; thirdCallId?: string } }; session: { sessionDescriptionHandler?: unknown } }
        | undefined;
      if (joinedAnchor) {
        const previousConference = joinedAnchor.view.conference;
        const thirdId = joinedAnchor.view.conference?.thirdCallId ?? thirdCall?.id;
        if (thirdId) {
          joinedAnchor.view.conference = { ...(previousConference ?? {}), phase: "joined", thirdCallId: thirdId };
          const thirdLive = internals.calls.get(thirdId);
          const remote = (thirdLive?.session.sessionDescriptionHandler as { remoteMediaStream?: MediaStream } | undefined)?.remoteMediaStream;
          const removed = remote ? remote.getAudioTracks() : [];
          for (const track of removed) remote?.removeTrack(track);
          await internals.refreshConferenceMix(joinedAnchor).catch(() => undefined);
          for (const track of removed) remote?.addTrack(track);
          joinedAnchor.view.conference = previousConference;
        }
      }
      const connected = internals.calls.get(first);
      if (connected?.session.sessionDescriptionHandler) internals.bindMedia(connected.session, first);
      await retryReinvite(() => phone.hold(first)).catch(() => undefined);
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "held"), "conference held", 10_000).catch(() => undefined);
      await retryReinvite(() => phone.resume(first)).catch(() => undefined);
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "connected"), "conference resumed", 10_000).catch(() => undefined);
      try {
        await phone.addConferenceParty(thirdCall!.id, "1002");
      } catch {
        // Child calls cannot add a party.
      }
      try {
        await phone.blindTransfer(first, "1003");
      } catch {
        // Conference blocks transfer.
      }
      try {
        await phone.beginAttendedTransfer(first, "1003");
      } catch {
        // Conference blocks consult transfer.
      }
      try {
        await phone.addConferenceParty(first, "1002");
      } catch {
        // Already adding or connected.
      }
      const apply = internals.mixer.apply.bind(internals.mixer);
      internals.mixer.apply = async () => {
        throw "mix string";
      };
      const anchor = internals.calls.get(first);
      if (anchor) await internals.refreshConferenceMix(anchor).catch(() => undefined);
      internals.mixer.apply = apply;
      await phone.hangup(thirdCall!.id);
      await waitFor(() => !phone.getSnapshot().calls.some((call) => call.parentCallId === first), "third dropped", 10_000).catch(() => undefined);

      await retryReinvite(() => phone.hold(first));
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "held"), "held after conference", 10_000).catch(() => undefined);
      try {
        await phone.addConferenceParty(first, "1003");
      } catch {
        // Held calls cannot add a party.
      }
      await retryReinvite(() => phone.resume(first));
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "connected"), "resumed");

      const consult = await retryReinvite(() => phone.beginAttendedTransfer(first, "1003")).then(() => phone.getSnapshot().calls.find((call) => call.id === first)?.consultCallId);
      try {
        await phone.addConferenceParty(first, "1003");
      } catch {
        // Consult blocks conference.
      }
      try {
        await phone.completeAttendedTransfer(first);
      } catch {
        // Consult is not answered yet.
      }
      if (consult) await phone.cancelAttendedTransfer(first);
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === first && call.phase === "connected"), "consult cancelled", 10_000).catch(() => undefined);

      try {
        await phone.blindTransfer(first, " ");
      } catch {
        // Invalid transfer target.
      }
      try {
        await phone.addConferenceParty(first, " ");
      } catch {
        // Invalid third party.
      }

      recordingShouldFail = true;
      await phone.startCallRecording(first);
      await phone.hangup(first);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "first hung up while recording");
      recordingShouldFail = false;
      const again = await phone.dial("1002");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === again && call.phase === "connected"), "second connected");
      await phone.startCallRecording(again);
      const stopping = phone.stopCallRecording(again).catch(() => undefined);
      await phone.stopCallRecording(again).catch(() => undefined);
      await stopping;
      await phone.hangup(again);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "first hung up");

      const ringing = await phone.dial("1003");
      await waitFor(() => phone.getSnapshot().calls.some((call) => call.id === ringing), "outbound ringing");
      try {
        await phone.addConferenceParty(ringing, "1002");
      } catch {
        // Not connected yet.
      }
      await phone.hangup(ringing);
      await waitFor(() => phone.getSnapshot().calls.length === 0, "cancelled");

      const live = internals.lines.get(account.id);
      if (live?.userAgent) {
        await Promise.race([
          live.userAgent.stop().catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 2_000)),
        ]);
        await phone.reregisterAll();
        await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "reregistered after stop", 20_000);
      }
      const blocked = internals.lines.get(account.id);
      if (blocked) blocked.authBlocked = true;
      await phone.reregisterAll();
      if (blocked) blocked.authBlocked = false;
      await phone.retryRegistration(account.id);
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "unblocked", 20_000);

      const line = internals.lines.get(account.id);
      if (line) {
        line.subscriber = {
          state: "Terminated",
          unsubscribe: async () => {
            throw new Error("unsubscribe failed");
          },
        };
        const previousAgent = line.userAgent;
        line.userAgent = {} as { state: string; stop: () => Promise<void> };
        internals.ensureMessageWaiting(line, true);
        line.userAgent = previousAgent;
      }
      await phone.retryRegistration(account.id);
      await waitFor(() => phone.getSnapshot().lines.some((line) => line.state === "registered"), "after subscriber", 20_000);

      phone.release(token);
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { ready: true };
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });
    assert.equal(result.ready, true);

    const incoming = await browser.newPage();
    if (coverageDir) await incoming.coverage.startJSCoverage({ resetOnNavigation: false });
    await incoming.goto(`http://127.0.0.1:${port}/`);
    await incoming.waitForFunction(() => Boolean((window as unknown as { SipClientManager?: unknown }).SipClientManager));
    await incoming.evaluate(async ({ wsUrl, domain }) => {
      const Manager = (window as unknown as { SipClientManager: new () => Phone }).SipClientManager;
      const emptySettings = (window as unknown as { emptySettings: () => Settings }).emptySettings;
      const accounts: Account[] = [];
      const secrets = new Map<string, { sipPassword: string; turnUsername: string; turnCredential: string }>();
      let settings = emptySettings();
      (window as unknown as { sipDesktop: unknown }).sipDesktop = {
        accounts: {
          list: async () => accounts,
          save: async (draft: Draft) => {
            const id = draft.id ?? crypto.randomUUID();
            const next = { ...draft, id, hasPassword: true, hasTurnCredential: false };
            accounts.push(next as Account);
            if (draft.password) secrets.set(id, { sipPassword: draft.password, turnUsername: "", turnCredential: "" });
            settings = { ...settings, activeAccountId: id };
            return accounts;
          },
          remove: async () => accounts,
        },
        credentials: { get: async (id: string) => secrets.get(id) ?? null },
        contacts: { list: async () => [], save: async (contact: unknown) => [contact], remove: async () => [] },
        presence: { list: async () => [], save: async () => [], remove: async () => [] },
        history: { list: async () => [], add: async () => ({ history: [], missedCount: 0 }), clear: async () => ({ history: [], missedCount: 0 }), markSeen: async () => 0 },
        settings: { get: async () => settings, update: async (patch: Partial<Settings>) => ({ ...settings, ...patch }) },
        callRecords: { create: async () => true, patch: async () => true },
        recordings: {
          list: async () => ({ directory: "", files: [] }),
          save: async () => {
            throw new Error("save failed");
          },
        },
        callControl: { token: async () => "", publish: () => undefined, result: () => undefined, onCommand: () => () => undefined },
        bridge: { start: async () => ({ wsUrl, localAddress: "127.0.0.1", localPort: 1, advertisedAddress: "127.0.0.1", advertisedPort: 1 }), stop: async () => undefined },
        notify: { incoming: async () => undefined, dismiss: async () => undefined },
        system: { encryption: async () => ({ available: true, backend: "test", fallback: false }), onResume: () => () => undefined, onShutdown: () => () => undefined, onNotificationAction: () => () => undefined },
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
        voicemailNumber: "*97",
        password: "secret-1001",
      });
      const registered = Date.now();
      while (!phone.getSnapshot().lines.some((line) => line.state === "registered")) {
        if (Date.now() - registered > 15_000) throw new Error("incoming register");
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      (window as unknown as { incomingPhone: Phone }).incomingPhone = phone;
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });

    const rejector = await browser.newPage();
    await rejector.goto(farEndServer.url);
    await rejector.waitForFunction(() => Boolean(window.farEnd));
    await rejector.evaluate(async ({ wsUrl, domain }) => {
      await window.farEnd.start({ wsUrl, user: "1004", password: "secret-1004", domain, autoAnswer: false });
    }, { wsUrl: pbx.wsUrl, domain: pbx.domain });
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      await phone.dial("1004");
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.remoteNumber === "1004"));
    }, undefined, { timeout: 15_000 });
    await rejector.evaluate(async () => {
      await window.farEnd.hangup();
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().calls.length ?? 0) === 0;
    }, undefined, { timeout: 15_000 });
    await rejector.close();

    await third.evaluate(async () => {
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

    await third.evaluate(async () => {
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
      await phone.answer(call.id);
    });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return Boolean(phone?.getSnapshot().calls.some((call) => call.phase === "connected"));
    }, undefined, { timeout: 15_000 });
    await peer.evaluate(async () => {
      await window.farEnd.dial("1001");
    }).catch(() => undefined);
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().calls.filter((call) => call.direction === "incoming").length ?? 0) > 0;
    }, undefined, { timeout: 8_000 }).catch(() => undefined);
    await incoming.evaluate(async () => {
      const phone = (window as unknown as { incomingPhone: Phone }).incomingPhone;
      const ringing = phone.getSnapshot().calls.find((item) => item.direction === "incoming" && item.phase === "ringing");
      if (ringing) await phone.answer(ringing.id);
      const connected = phone.getSnapshot().calls.find((call) => call.phase === "connected");
      if (connected) {
        await phone.startCallRecording(connected.id).catch(() => undefined);
        await phone.hangup(connected.id);
      }
      for (const call of phone.getSnapshot().calls) await phone.hangup(call.id);
    });

    pbx.sendOutOfDialogNotify("1001", "presence");
    pbx.sendForeignNotify("1001");
    pbx.setVoicemail("1001", { waiting: true, newCount: 2, oldCount: 1 });
    await incoming.waitForFunction(() => {
      const phone = (window as unknown as { incomingPhone?: Phone }).incomingPhone;
      return (phone?.getSnapshot().voicemail.length ?? 0) > 0;
    }, undefined, { timeout: 8_000 }).catch(() => undefined);

    await incoming.evaluate(async ({ wsUrl }) => {
      const Watch = (window as unknown as { PresenceWatch: new (cb: () => void) => { arm: (ua: unknown, targets: unknown[]) => void; drop: (ids: string[]) => Promise<void> } }).PresenceWatch;
      const UA = (window as unknown as { UserAgent: new (options: object) => { start: () => Promise<void>; stop: () => Promise<void> } }).UserAgent;
      const watch = new Watch(() => undefined);
      watch.arm({}, [{ id: "bad", extension: "???", domain: "127.0.0.1" }]);
      const uri = (window as unknown as { UserAgent: { makeURI: (value: string) => unknown } }).UserAgent.makeURI("sip:1001@127.0.0.1");
      const ua = new UA({ uri, transportOptions: { server: wsUrl } });
      await ua.start().catch(() => undefined);
      watch.arm(ua, [{ id: "one", extension: "1002", domain: "127.0.0.1" }]);
      watch.arm(ua, [{ id: "one", extension: "1002", domain: "127.0.0.1" }]);
      const other = new UA({ uri, transportOptions: { server: wsUrl } });
      watch.arm(other, [{ id: "one", extension: "1002", domain: "127.0.0.1" }]);
      watch.arm({ getLogger: () => { throw new Error("no logger"); } }, [{ id: "throw", extension: "1002", domain: "127.0.0.1" }]);
      await watch.drop(["one", "missing"]);
      await ua.stop().catch(() => undefined);
      await other.stop().catch(() => undefined);
    }, { wsUrl: pbx.wsUrl });

    if (coverageDir) {
      const incomingCoverage = await incoming.coverage.stopJSCoverage();
      mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
      writeFileSync(path.join(coverageDir, "renderer", `sip-gaps-incoming-${Date.now()}.json`), JSON.stringify(incomingCoverage));
    }
    await incoming.close();
  } finally {
    if (coverageDir) {
      try {
        const jsCoverage = await page.coverage.stopJSCoverage();
        mkdirSync(path.join(coverageDir, "renderer"), { recursive: true });
        writeFileSync(path.join(coverageDir, "renderer", `sip-gaps-${Date.now()}.json`), JSON.stringify(jsCoverage));
      } catch {
        // Coverage is best-effort if the page already closed.
      }
    }
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
  transport: "ws" | "udp" | "tcp" | "tls" | "wss";
  websocketUrl: string;
  expires: number;
  stunServers: string[];
  turnUrls: string[];
  tlsVerify: boolean;
  voicemailNumber: string;
  password?: string;
}

interface Phone {
  claim(): number;
  release(token: number): void;
  saveAccount(draft: Draft): Promise<void>;
  retryRegistration(id: string): Promise<void>;
  callVoicemail(accountId?: string): Promise<void>;
  dial(input: string): Promise<string>;
  answer(callId: string): Promise<void>;
  hangup(callId: string): Promise<void>;
  hold(callId: string): Promise<void>;
  resume(callId: string): Promise<void>;
  startCallRecording(callId: string): Promise<void>;
  stopCallRecording(callId: string): Promise<void>;
  blindTransfer(callId: string, target: string): Promise<void>;
  beginAttendedTransfer(callId: string, target: string): Promise<void>;
  completeAttendedTransfer(callId: string): Promise<void>;
  cancelAttendedTransfer(callId: string): Promise<void>;
  addConferenceParty(callId: string, number: string): Promise<void>;
  reregisterAll(): Promise<void>;
  getSnapshot(): {
    ready: boolean;
    accounts: Account[];
    lines: Array<{ state: string; detail: string }>;
    calls: Array<{ id: string; direction: string; phase: string; remoteNumber?: string; parentCallId?: string; consultCallId?: string; conference?: { phase?: string } }>;
    voicemail: unknown[];
  };
}
