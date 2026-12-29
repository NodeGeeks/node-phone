import {
  Invitation,
  Inviter,
  Notification,
  Registerer,
  RegistererState,
  SessionState,
  SIPExtension,
  Subscriber,
  SubscriptionState,
  UserAgent,
  UserAgentState,
  Web,
  type Session,
  type SessionDescriptionHandler,
} from "sip.js";
import { CallRecordReporter, measuredSeconds, parseInviteHints, type CallTiming, type HeaderBag } from "../../shared/call-records";
import type { SavedRecordingFile } from "../../shared/call-recording";
import { applyMessageWaiting, clearMessageWaiting, parseMessageWaiting } from "../../shared/mwi";
import {
  attachThirdCall,
  audioMix,
  dialThirdParty,
  dropThirdParty,
  idleConference,
  joinThirdParty,
  usesLocalMix,
} from "../../shared/conference";
import { PresenceBook } from "../../shared/presence";
import { applyCandidate, discoveryCandidates, fallbackLookup, rememberedConnection } from "../../shared/sip-discovery";
import {
  emptySettings,
  type AccountSecret,
  type CallDisposition,
  type CallLogEntry,
  type CallControlSettingsPatch,
  type CallRecordsSettingsPatch,
  type SipAccount,
} from "../../shared/types";
import type { CallView, LineState, LineStatus, SoftphoneSnapshot } from "../types/softphone";
import { AudioManager } from "./AudioManager";
import { ConferenceMixer } from "./ConferenceMixer";
import { LocalCallRecorder } from "./LocalCallRecorder";
import { explainSipStatus, isAuthFailure } from "./diagnostics";
import { PresenceWatch } from "./presence-watch";
import { preferTelephonyCodecs } from "./sdp";
import { accountLabel, dialUri, signalingTarget, webSocketUrl } from "./targets";

interface Line {
  account: SipAccount;
  userAgent?: UserAgent;
  registerer?: Registerer;
  subscriber?: Subscriber;
  attempt: number;
  authBlocked: boolean;
  closing: boolean;
  probing: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
}

type RegisterResult = "registered" | "auth-failed" | "failed";

interface LiveCall {
  view: CallView;
  session: Session;
  account: SipAccount;
  disposition?: CallDisposition;
  answered: boolean;
  failed: boolean;
  transferred: boolean;
  finishQueued: boolean;
  qualityTimer?: ReturnType<typeof setInterval>;
  finished: boolean;
  holdStartedAt?: number;
  holdClosedMs: number;
  muteStartedAt?: number;
  muteClosedMs: number;
  earlyMediaAt?: number;
}

export class SipClientManager {
  readonly audio = new AudioManager();
  private readonly mixer = new ConferenceMixer();
  private readonly recorder = new LocalCallRecorder();
  private recordingSave: Promise<void> | null = null;
  private readonly records = new CallRecordReporter({
    create: (body) => window.sipDesktop.callRecords.create(body),
    patch: (callId, body) => window.sipDesktop.callRecords.patch(callId, body),
  });
  private token = 0;
  private chain: Promise<void> = Promise.resolve();
  private accounts: SipAccount[] = [];
  private lines = new Map<string, Line>();
  private calls = new Map<string, LiveCall>();
  private listeners = new Set<() => void>();
  private readonly presenceBook = new PresenceBook();
  private readonly presenceOpen = new Set<string>();
  private readonly presenceWatch = new PresenceWatch((extensionId, contentType, body) => {
    const entry = this.presenceBook.list().find((item) => item.id === extensionId);
    if (!entry || !this.presenceOpen.has(entry.accountId)) return;
    this.presenceBook.applyNotify(extensionId, contentType, body);
    this.publishExtensions();
  });
  private snapshot: SoftphoneSnapshot = {
    ready: false,
    accounts: [],
    lines: [],
    voicemail: [],
    extensions: [],
    calls: [],
    contacts: [],
    history: [],
    settings: emptySettings(),
    microphones: [],
    speakers: [],
    encryption: { available: false, backend: "unknown", fallback: false },
    recording: null,
    recordings: [],
    recordingsDirectory: "",
    error: null,
  };

  constructor() {
    this.audio.setDeviceListener(() => {
      void this.refreshDevices();
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): SoftphoneSnapshot => this.snapshot;

  claim(): number {
    const token = ++this.token;
    this.enqueue(async () => {
      if (token !== this.token) return;
      await this.boot(token);
    });
    return token;
  }

  release(token: number): void {
    if (this.token !== token) return;
    this.token += 1;
    this.enqueue(() => this.teardown());
  }

  dismissError(): void {
    this.patch({ error: null });
  }

  showError(message: string): void {
    this.patch({ error: message });
  }

  async refreshDevices(): Promise<void> {
    try {
      const devices = await this.audio.listDevices();
      const audio = { ...this.snapshot.settings.audio };
      if (audio.microphoneId && !devices.microphones.some((device) => device.deviceId === audio.microphoneId)) {
        audio.microphoneId = "";
      }
      if (audio.speakerId && !devices.speakers.some((device) => device.deviceId === audio.speakerId)) {
        audio.speakerId = "";
      }
      if (audio.ringerId && !devices.speakers.some((device) => device.deviceId === audio.ringerId)) {
        audio.ringerId = "";
      }
      const changed =
        audio.microphoneId !== this.snapshot.settings.audio.microphoneId ||
        audio.speakerId !== this.snapshot.settings.audio.speakerId ||
        audio.ringerId !== this.snapshot.settings.audio.ringerId;
      this.audio.setPrefs(audio);
      if (changed && this.snapshot.ready) {
        const settings = await window.sipDesktop.settings.update({ audio });
        this.patch({ microphones: devices.microphones, speakers: devices.speakers, settings });
        return;
      }
      this.patch({
        microphones: devices.microphones,
        speakers: devices.speakers,
        settings: { ...this.snapshot.settings, audio },
      });
    } catch (error) {
      this.fail(error, "Microphone and speaker list could not be read.");
    }
  }

  async enableMicrophoneLabels(): Promise<void> {
    await this.audio.requestLabels();
    await this.refreshDevices();
  }

  async saveAccount(draft: Parameters<typeof window.sipDesktop.accounts.save>[0]): Promise<void> {
    const previous = new Set(this.accounts.map((account) => account.id));
    const accounts = await window.sipDesktop.accounts.save(draft);
    const saved = draft.id
      ? accounts.find((account) => account.id === draft.id)
      : accounts.find((account) => !previous.has(account.id));
    this.accounts = accounts;
    this.patch({ accounts });
    if (!saved) return;
    const line = this.lines.get(saved.id);
    if (line) line.authBlocked = false;
    if (saved.enabled) await this.register(saved);
    else await this.unregister(saved.id);
  }

  async removeAccount(id: string): Promise<void> {
    await this.unregister(id);
    const accounts = await window.sipDesktop.accounts.remove(id);
    const watched = await window.sipDesktop.presence.list();
    this.accounts = accounts;
    this.presenceBook.replaceWatched(watched);
    this.patch({
      accounts,
      lines: this.snapshot.lines.filter((line) => line.accountId !== id),
      extensions: this.presenceBook.list(),
    });
  }

  async watchExtension(extension: string, label = ""): Promise<void> {
    const account = this.accountFor();
    if (!account) throw new Error("Choose an account before watching an extension.");
    const watched = await window.sipDesktop.presence.save({
      id: crypto.randomUUID(),
      accountId: account.id,
      extension,
      label,
    });
    this.presenceBook.replaceWatched(watched);
    this.publishExtensions();
    if (this.presenceOpen.has(account.id)) this.onRegistered(account.id);
  }

  async unwatchExtension(id: string): Promise<void> {
    const watched = await window.sipDesktop.presence.remove(id);
    await this.presenceWatch.drop([id]);
    this.presenceBook.replaceWatched(watched);
    this.publishExtensions();
  }

  async retryRegistration(id: string): Promise<void> {
    const account = this.accounts.find((item) => item.id === id);
    const line = this.lines.get(id);
    if (!account) return;
    if (line) line.authBlocked = false;
    await this.register(account);
  }

  async selectAccount(id: string): Promise<void> {
    const settings = await window.sipDesktop.settings.update({ activeAccountId: id });
    this.patch({ settings });
  }

  async updateAudio(audio: SoftphoneSnapshot["settings"]["audio"]): Promise<void> {
    this.audio.setPrefs(audio);
    const settings = await window.sipDesktop.settings.update({ audio });
    this.patch({ settings });
  }

  async updateCallControl(patch: CallControlSettingsPatch): Promise<void> {
    const settings = await window.sipDesktop.settings.update({ callControl: patch });
    this.patch({ settings });
  }

  async revealCallControlToken(): Promise<string> {
    return window.sipDesktop.callControl.token();
  }

  async updateCallRecords(patch: CallRecordsSettingsPatch): Promise<void> {
    const settings = await window.sipDesktop.settings.update({ callRecords: patch });
    this.patch({ settings });
  }

  async saveContact(contact: SoftphoneSnapshot["contacts"][number]): Promise<void> {
    const contacts = await window.sipDesktop.contacts.save(contact);
    this.patch({ contacts });
  }

  async removeContact(id: string): Promise<void> {
    const contacts = await window.sipDesktop.contacts.remove(id);
    this.patch({ contacts });
  }

  async clearHistory(): Promise<void> {
    const result = await window.sipDesktop.history.clear();
    this.patch({
      history: result.history,
      settings: { ...this.snapshot.settings, missedCount: result.missedCount },
    });
  }

  async markHistorySeen(): Promise<void> {
    const missedCount = await window.sipDesktop.history.markSeen();
    this.patch({ settings: { ...this.snapshot.settings, missedCount } });
  }

  async callVoicemail(accountId?: string): Promise<void> {
    const account = accountId ? this.accounts.find((item) => item.id === accountId) : this.accountFor();
    if (!account) throw new Error("Choose an account before dialing.");
    const number = account.voicemailNumber.trim();
    if (!number) return;
    await this.dial(number, { accountId: account.id });
  }

  async dial(input: string, options?: { accountId?: string; parentCallId?: string }): Promise<string> {
    const account = this.accountFor(options?.accountId);
    if (!account) throw new Error("Choose an account before dialing.");
    const line = this.lines.get(account.id);
    if (!line?.userAgent || line.userAgent.state !== UserAgentState.Started) {
      throw new Error("That account is not connected yet.");
    }
    const uriText = dialUri(input, account.domain);
    const target = uriText ? UserAgent.makeURI(uriText) : undefined;
    if (!target) throw new Error("Enter a number or SIP URI.");
    const inviter = new Inviter(line.userAgent, target, {
      earlyMedia: true,
      sessionDescriptionHandlerModifiers: [preferTelephonyCodecs],
      sessionDescriptionHandlerOptions: mediaOptions(this.audio),
    });
    const live = this.trackCall(inviter, account, "outgoing", options?.parentCallId);
    this.bindMedia(inviter, live.view.id);
    inviter.stateChange.addListener((state) => this.onSessionState(live, state));
    try {
      await inviter.invite({
        requestDelegate: {
          onProgress: (response) => {
            const code = response.message.statusCode ?? 0;
            if (code === 180) this.patchCall(live.view.id, { phase: "ringing" });
            if (code === 183) {
              this.noteEarlyMedia(live.view.id);
              this.patchCall(live.view.id, { phase: "connecting", earlyMedia: true });
              this.pullRemote(inviter, live.view.id);
            }
            this.noteCallHints(live, response.message);
            this.syncTones();
          },
          onAccept: (response) => {
            this.noteCallHints(live, response.message);
          },
          onReject: (response) => {
            const code = response.message.statusCode ?? 0;
            if (code >= 400 && code !== 487) live.failed = true;
          },
          onRedirect: () => {
            live.failed = true;
          },
        },
      });
    } catch (error) {
      live.failed = true;
      this.scheduleFinish(live);
      throw error;
    }
    const settings = await window.sipDesktop.settings.update({ lastDialed: input.trim() });
    this.patch({ settings });
    this.syncTones();
    return live.view.id;
  }

  async answer(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || !(live.session instanceof Invitation)) return;
    for (const other of this.calls.values()) {
      if (other.view.id !== callId && other.view.phase === "connected" && !other.view.held) {
        await this.hold(other.view.id);
      }
    }
    this.bindMedia(live.session, callId);
    await live.session.accept({
      sessionDescriptionHandlerModifiers: [preferTelephonyCodecs],
      sessionDescriptionHandlerOptions: mediaOptions(this.audio),
    });
    await window.sipDesktop.notify.dismiss(callId);
  }

  async decline(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || !(live.session instanceof Invitation)) return;
    live.disposition = "declined";
    await live.session.reject({ statusCode: 486, reasonPhrase: "Busy Here" });
    await window.sipDesktop.notify.dismiss(callId);
  }

  async ignore(callId: string): Promise<void> {
    this.patchCall(callId, { ignored: true });
    this.syncTones();
    await window.sipDesktop.notify.dismiss(callId);
  }

  async hangup(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live) return;
    if (!live.answered) live.disposition = live.view.direction === "incoming" ? "declined" : "cancelled";
    const session = live.session;
    if (session.state === SessionState.Established) await session.bye();
    else if (session instanceof Inviter && session.state !== SessionState.Terminated && session.state !== SessionState.Terminating) {
      await session.cancel();
    } else if (session instanceof Invitation && session.state !== SessionState.Terminated && session.state !== SessionState.Terminating) {
      await session.reject({ statusCode: 486, reasonPhrase: "Busy Here" });
    }
    await window.sipDesktop.notify.dismiss(callId);
  }

  async startCallRecording(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.view.phase !== "connected") throw new Error("Recording starts after the call connects.");
    if (this.recorder.activeSession()) throw new Error("A recording is already in progress.");
    const handler = webHandler(live.session);
    const remote = liveAudio(handler?.remoteMediaStream);
    let local = liveAudio(handler?.localMediaStream);
    let ownedLocal: MediaStream | null = null;
    if (!local) {
      try {
        ownedLocal = await navigator.mediaDevices.getUserMedia(this.audio.constraints());
        local = liveAudio(ownedLocal);
      } catch {
        ownedLocal = null;
        local = null;
      }
    }
    const session = await this.recorder.start({
      callId,
      remoteNumber: live.view.remoteNumber,
      startedAt: Date.now(),
      local,
      remote,
      ownedLocal,
    });
    this.patch({ recording: session });
  }

  async stopCallRecording(callId: string): Promise<void> {
    const active = this.recorder.activeSession();
    if (active && active.callId !== callId) throw new Error("There is no recording to stop.");
    if (!active && !this.recordingSave) throw new Error("There is no recording to stop.");
    await this.persistRecording();
  }

  mute(callId: string, muted: boolean): void {
    const live = this.calls.get(callId);
    const handler = webHandler(live?.session);
    handler?.localMediaStream.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
    if (live) {
      const at = Date.now();
      if (muted) {
        if (live.muteStartedAt === undefined) live.muteStartedAt = at;
      } else if (live.muteStartedAt !== undefined) {
        live.muteClosedMs += Math.max(0, at - live.muteStartedAt);
        live.muteStartedAt = undefined;
        this.publishMetrics(live, at);
      }
      const phase = live.view.conference?.phase;
      if (phase === "dialing" || phase === "joined") this.mixer.setMicMuted(muted);
    }
    this.patchCall(callId, { muted });
  }

  async hold(callId: string): Promise<void> {
    await this.holdCall(callId);
    await this.syncConferenceHold(callId, true);
  }

  async resume(callId: string): Promise<void> {
    await this.resumeCall(callId);
    await this.syncConferenceHold(callId, false);
    const live = this.calls.get(callId);
    if (live?.view.conference && usesLocalMix(live.view.conference)) await this.refreshConferenceMix(live);
  }

  async sendDtmf(callId: string, tone: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.session.state !== SessionState.Established) return;
    await this.audio.playDtmf(tone);
    const handler = webHandler(live.session);
    const sender = handler?.peerConnection?.getSenders().find((item) => item.track?.kind === "audio");
    if (sender?.dtmf?.canInsertDTMF) {
      sender.dtmf.insertDTMF(tone, 160, 70);
      return;
    }
    await live.session.info({
      requestOptions: {
        body: {
          contentDisposition: "render",
          contentType: "application/dtmf-relay",
          content: `Signal=${tone}\r\nDuration=160\r\n`,
        },
      },
    });
  }

  async blindTransfer(callId: string, target: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live) return;
    if (this.conferenceBusy(live)) throw new Error("Drop the third party before transferring.");
    const uri = UserAgent.makeURI(dialUri(target, live.account.domain) ?? "");
    if (!uri) throw new Error("That transfer target is not a dialable number.");
    await live.session.refer(uri);
    live.transferred = true;
    this.records.markTransferred(live.view.id);
  }

  async beginAttendedTransfer(callId: string, target: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live) return;
    if (this.conferenceBusy(live)) throw new Error("Drop the third party before transferring.");
    if (!live.view.held) await this.hold(callId);
    const consultId = await this.dial(target, { accountId: live.account.id, parentCallId: callId });
    this.patchCall(callId, { consultCallId: consultId });
  }

  async completeAttendedTransfer(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    const consult = live?.view.consultCallId ? this.calls.get(live.view.consultCallId) : undefined;
    if (!live || !consult || consult.session.state !== SessionState.Established) {
      throw new Error("Answer the consult call before completing the transfer.");
    }
    await live.session.refer(consult.session);
    live.transferred = true;
    this.records.markTransferred(live.view.id);
  }

  async cancelAttendedTransfer(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live?.view.consultCallId) return;
    await this.hangup(live.view.consultCallId);
    if (live.view.held) await this.resume(callId);
  }

  async addConferenceParty(callId: string, number: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live) throw new Error("That call is no longer up.");
    if (live.view.parentCallId) throw new Error("Add the third party from the original call.");
    if (live.view.consultCallId) throw new Error("Finish the transfer before adding a third party.");
    if (live.view.held) throw new Error("Resume the call, then add a third party.");
    if (live.view.phase !== "connected") throw new Error("Add a third party once the call is connected.");
    const previous = live.view.conference;
    const dialing = dialThirdParty(previous ?? idleConference(this.conferenceSeed(live)), number);
    this.patchCall(callId, { conference: dialing });
    let thirdId: string;
    try {
      thirdId = await this.dial(number.trim(), { accountId: live.account.id, parentCallId: callId });
    } catch (error) {
      const current = this.calls.get(callId);
      if (current?.view.conference?.phase === "dialing" && !current.view.conference.thirdCallId) {
        this.patchCall(callId, { conference: previous });
      }
      throw error;
    }
    const current = this.calls.get(callId);
    const conference = current?.view.conference;
    if (!current || !conference || (conference.phase !== "dialing" && conference.thirdCallId !== thirdId)) {
      await this.hangup(thirdId);
      return;
    }
    if (conference.phase === "joined" && conference.thirdCallId === thirdId) return;
    const attached = attachThirdCall(conference, thirdId);
    this.patchCall(callId, { conference: attached });
    const third = this.calls.get(thirdId);
    const anchor = this.calls.get(callId);
    if (third?.answered && anchor) this.joinConference(anchor, third);
  }

  async dropConferenceParty(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    const conference = live?.view.conference;
    if (!live || !conference) throw new Error("There is no third party to drop.");
    const thirdId = conference.thirdCallId;
    this.patchCall(callId, { conference: dropThirdParty(conference) });
    await this.restoreAnchorAudio(live);
    if (thirdId) await this.hangup(thirdId);
  }

  async reregisterAll(): Promise<void> {
    if (!navigator.onLine) return;
    for (const account of this.accounts.filter((item) => item.enabled)) {
      const line = this.lines.get(account.id);
      if (line?.authBlocked) continue;
      try {
        if (line?.userAgent?.state === UserAgentState.Started) {
          await line.userAgent.reconnect();
          await line.registerer?.register({
            requestDelegate: {
              onAccept: () => this.onRegistered(account.id),
            },
          });
          this.markRegistered(line, true);
        } else {
          await this.register(account);
        }
      } catch (error) {
        void this.releasePresence(account.id);
        this.armRetry(account.id, error instanceof Error ? error.message : "Reconnect failed.");
      }
    }
  }

  markOffline(): void {
    for (const line of this.lines.values()) {
      if (line.retryTimer) clearTimeout(line.retryTimer);
      line.retryTimer = undefined;
      this.setLine(line.account.id, "unregistered", "Network offline. Registration resumes when the link returns.");
      void this.releasePresence(line.account.id);
    }
  }

  private async holdCall(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || live.view.held) return;
    await live.session.invite({
      sessionDescriptionHandlerModifiers: [Web.holdModifier],
      sessionDescriptionHandlerOptions: mediaOptions(this.audio, true),
    });
    const at = Date.now();
    if (live.holdStartedAt === undefined) live.holdStartedAt = at;
    this.patchCall(callId, { held: true, phase: "held" });
    this.publishMetrics(live, at);
  }

  private async resumeCall(callId: string): Promise<void> {
    const live = this.calls.get(callId);
    if (!live || !live.view.held) return;
    await live.session.invite({
      sessionDescriptionHandlerOptions: mediaOptions(this.audio, false),
    });
    const at = Date.now();
    if (live.holdStartedAt !== undefined) {
      live.holdClosedMs += Math.max(0, at - live.holdStartedAt);
      live.holdStartedAt = undefined;
    }
    this.patchCall(callId, { held: false, phase: "connected" });
    this.publishMetrics(live, at);
  }

  private async syncConferenceHold(callId: string, hold: boolean): Promise<void> {
    const live = this.calls.get(callId);
    const phase = live?.view.conference?.phase;
    const thirdId = live?.view.conference?.thirdCallId;
    if (!thirdId || (phase !== "dialing" && phase !== "joined")) return;
    const third = this.calls.get(thirdId);
    if (!third || third.session.state !== SessionState.Established) return;
    if (hold) await this.holdCall(thirdId);
    else await this.resumeCall(thirdId);
  }

  private conferenceBusy(live: LiveCall): boolean {
    const phase = live.view.conference?.phase;
    return phase === "dialing" || phase === "joined";
  }

  private conferenceSeed(live: LiveCall) {
    return {
      selfNumber: live.account.username,
      selfName: live.account.displayName || live.account.username,
      originalNumber: live.view.remoteNumber,
      originalName: live.view.remoteName,
    };
  }

  private joinConference(anchor: LiveCall, third: LiveCall): void {
    const conference = anchor.view.conference;
    if (!conference || conference.phase !== "dialing") return;
    if (conference.thirdCallId && conference.thirdCallId !== third.view.id) return;
    this.patchCall(anchor.view.id, {
      conference: joinThirdParty(conference, {
        callId: third.view.id,
        number: third.view.remoteNumber,
        name: third.view.remoteName,
      }),
    });
    const updated = this.calls.get(anchor.view.id);
    if (updated) void this.finishJoin(updated, third);
  }

  private async finishJoin(anchor: LiveCall, third: LiveCall): Promise<void> {
    try {
      await this.refreshConferenceMix(anchor);
      if (anchor.view.held && third.session.state === SessionState.Established && !third.view.held) {
        await this.holdCall(third.view.id);
      }
    } catch (error) {
      this.fail(error, "The conference audio could not be mixed.");
    }
  }

  private async refreshConferenceMix(anchor: LiveCall): Promise<void> {
    const conference = this.calls.get(anchor.view.id)?.view.conference ?? anchor.view.conference;
    if (!conference || !usesLocalMix(conference)) return;
    const third = conference.thirdCallId ? this.calls.get(conference.thirdCallId) : undefined;
    const mic = webHandler(anchor.session)?.localMediaStream;
    const originalRemote = webHandler(anchor.session)?.remoteMediaStream;
    const thirdRemote = third ? webHandler(third.session)?.remoteMediaStream : undefined;
    if (!third || !mic?.getAudioTracks().length || !originalRemote?.getAudioTracks().length || !thirdRemote?.getAudioTracks().length) {
      return;
    }
    await this.mixer.apply({
      mixes: audioMix(conference),
      mic,
      micMuted: anchor.view.muted,
      legs: [
        { sink: "original", remote: originalRemote, setOutbound: (track) => replaceOutbound(anchor.session, track) },
        { sink: "third", remote: thirdRemote, setOutbound: (track) => replaceOutbound(third.session, track) },
      ],
      playLocal: (stream) => this.audio.attachRemote(stream),
    });
    const outbound = audioSender(third.session)?.track;
    webHandler(third.session)?.localMediaStream.getAudioTracks().forEach((track) => {
      if (track !== outbound) track.enabled = false;
    });
  }

  private async restoreAnchorAudio(anchor: LiveCall): Promise<void> {
    const mic = webHandler(anchor.session)?.localMediaStream.getAudioTracks()[0];
    const sender = audioSender(anchor.session);
    if (mic && sender && sender.track !== mic) await sender.replaceTrack(mic).catch(() => undefined);
    this.mixer.stop();
    const remote = webHandler(anchor.session)?.remoteMediaStream;
    if (remote && remote.getAudioTracks().length > 0 && anchor.session.state !== SessionState.Terminated) {
      await this.audio.attachRemote(remote);
    }
  }

  private detachConference(live: LiveCall): void {
    this.releaseThirdParty(live);
    const thirdId = live.view.conference?.thirdCallId;
    const phase = live.view.conference?.phase;
    if (thirdId && (phase === "dialing" || phase === "joined")) {
      this.mixer.stop();
      void this.hangup(thirdId).catch(() => undefined);
    }
  }

  private releaseThirdParty(live: LiveCall): void {
    const anchorId = live.view.parentCallId;
    if (!anchorId) return;
    const anchor = this.calls.get(anchorId);
    const conference = anchor?.view.conference;
    if (!anchor || !conference) return;
    if (conference.thirdCallId && conference.thirdCallId !== live.view.id) return;
    if (conference.phase !== "dialing" && conference.phase !== "joined") return;
    this.patchCall(anchorId, { conference: dropThirdParty(conference) });
    const updated = this.calls.get(anchorId);
    if (updated) void this.restoreAnchorAudio(updated).catch(() => undefined);
  }

  private conferenceOwnsPlayback(callId: string): boolean {
    const live = this.calls.get(callId);
    if (!live) return false;
    if (live.view.conference && usesLocalMix(live.view.conference)) return true;
    if (!live.view.parentCallId) return false;
    const anchor = this.calls.get(live.view.parentCallId);
    const conference = anchor?.view.conference;
    if (!conference || (conference.phase !== "dialing" && conference.phase !== "joined")) return false;
    return !conference.thirdCallId || conference.thirdCallId === callId;
  }

  private conferenceAnchor(callId: string): LiveCall | undefined {
    const live = this.calls.get(callId);
    if (!live) return undefined;
    if (live.view.conference) return live;
    if (!live.view.parentCallId) return undefined;
    return this.calls.get(live.view.parentCallId);
  }

  private noteConferenceEstablished(live: LiveCall): void {
    if (!live.view.parentCallId) return;
    const anchor = this.calls.get(live.view.parentCallId);
    if (!anchor?.view.conference || anchor.view.conference.phase !== "dialing") return;
    this.joinConference(anchor, live);
  }

  private async boot(token: number): Promise<void> {
    const [accounts, settings, contacts, history, encryption, listed, watched] = await Promise.all([
      window.sipDesktop.accounts.list(),
      window.sipDesktop.settings.get(),
      window.sipDesktop.contacts.list(),
      window.sipDesktop.history.list(),
      window.sipDesktop.system.encryption(),
      window.sipDesktop.recordings.list().catch(() => ({ directory: "", files: [] as SavedRecordingFile[] })),
      window.sipDesktop.presence.list(),
    ]);
    if (token !== this.token) return;
    this.accounts = accounts;
    this.presenceBook.replaceWatched(watched);
    this.audio.setPrefs(settings.audio);
    this.patch({
      ready: true,
      accounts,
      settings,
      contacts,
      history,
      encryption,
      recordings: listed.files,
      recordingsDirectory: listed.directory,
      extensions: this.presenceBook.list(),
    });
    await this.refreshDevices();
    for (const account of accounts.filter((item) => item.enabled)) {
      if (token !== this.token) return;
      await this.register(account);
    }
  }

  private async teardown(): Promise<void> {
    if (this.recorder.activeSession()) {
      await this.persistRecording().catch((error) => this.fail(error, "The recording could not be saved."));
    }
    const ids = [...this.lines.keys()];
    for (const id of ids) await this.unregister(id);
    this.mixer.stop();
    this.audio.stopAll();
    this.calls.clear();
    this.patch({ ready: false, calls: [], lines: [], voicemail: [] });
  }

  private async register(account: SipAccount): Promise<void> {
    await this.unregister(account.id);
    const line = this.ensureLine(account);
    line.closing = false;
    line.probing = false;
    if (line.authBlocked || !account.enabled) return;
    this.setLine(account.id, "registering", "Registering…");
    try {
      const secret = await window.sipDesktop.credentials.get(account.id);
      if (!secret?.sipPassword) {
        this.setLine(account.id, "unregistered", "No password is stored for this account.");
        return;
      }
      if (account.autoDiscover) {
        await this.discoverAndRegister(account, secret, line);
        return;
      }
      await this.connectAndRegister(account, secret, line, 8, true);
    } catch (error) {
      if (line.closing) return;
      void this.releasePresence(account.id);
      this.armRetry(account.id, error instanceof Error ? error.message : "Registration failed.");
    }
  }

  private async discoverAndRegister(account: SipAccount, secret: AccountSecret, line: Line): Promise<void> {
    line.probing = true;
    this.setLine(account.id, "registering", "Looking up the PBX…");
    let lookup;
    try {
      lookup = await window.sipDesktop.sip.lookup(account.domain);
    } catch {
      lookup = fallbackLookup(account.domain);
    }
    const candidates = discoveryCandidates(lookup, rememberedConnection(account));
    if (candidates.length === 0) {
      line.probing = false;
      this.setLine(
        account.id,
        "unregistered",
        `Could not find a SIP server for ${account.domain}. Check the PBX domain, or use advanced settings.`,
      );
      return;
    }
    for (const candidate of candidates) {
      if (line.closing) return;
      await this.stopAttempt(line);
      const next = applyCandidate(account, candidate);
      line.account = next;
      this.setLine(
        account.id,
        "registering",
        `Trying ${candidate.transport.toUpperCase()} on ${candidate.host}:${candidate.port}…`,
      );
      const result = await this.connectAndRegister(next, secret, line, 4, false);
      if (result === "registered" || result === "auth-failed") {
        line.probing = false;
        await this.rememberSuccess(next);
        return;
      }
    }
    line.probing = false;
    await this.stopAttempt(line);
    this.setLine(
      account.id,
      "unregistered",
      `Could not register ${account.username} at ${account.domain}. Tried WSS, then TLS, then UDP. Check the domain, extension, and password, or use advanced settings.`,
    );
  }

  private async rememberSuccess(account: SipAccount): Promise<void> {
    try {
      const accounts = await window.sipDesktop.accounts.remember(account.id, {
        transport: account.transport,
        signalingHost: account.signalingHost ?? "",
        signalingPort: account.signalingPort ?? 0,
        websocketUrl: account.websocketUrl,
      });
      this.accounts = accounts;
      this.patch({ accounts });
      const saved = accounts.find((item) => item.id === account.id);
      const line = this.lines.get(account.id);
      if (saved && line) line.account = saved;
    } catch {
      // Registration already succeeded. A later save can store the transport.
    }
  }

  private async connectAndRegister(
    account: SipAccount,
    secret: AccountSecret,
    line: Line,
    connectionTimeout: number,
    retryOnDrop: boolean,
  ): Promise<RegisterResult> {
    const server = await this.serverFor(account);
    const uri = UserAgent.makeURI(`sip:${encodeURIComponent(account.username)}@${account.domain}`);
    if (!uri) throw new Error("The SIP address is not valid.");
    let settle: (result: RegisterResult) => void = () => undefined;
    const outcome = new Promise<RegisterResult>((resolve) => {
      settle = resolve;
    });
    let settled = false;
    const finish = (result: RegisterResult) => {
      if (settled) return;
      settled = true;
      settle(result);
    };
    const userAgent = new UserAgent({
      uri,
      authorizationUsername: account.authUsername.trim() || account.username,
      authorizationPassword: secret.sipPassword,
      displayName: account.displayName.trim() || account.username,
      contactName: account.username,
      forceRport: true,
      logConfiguration: false,
      logBuiltinEnabled: false,
      logLevel: "error",
      logConnector: (level, _category, _label, content) => {
        if (level !== "error") return;
        console.error(
          content.replace(/authorizationPassword["']?\s*[:=]\s*\S+/gi, "authorizationPassword=[redacted]"),
        );
      },
      userAgentString: "NodePhone/0.1.0",
      sipExtension100rel: SIPExtension.Supported,
      sipExtensionReplaces: SIPExtension.Supported,
      transportOptions: { server, connectionTimeout, traceSip: false },
      sessionDescriptionHandlerFactoryOptions: {
        iceGatheringTimeout: 4000,
        peerConnectionConfiguration: { iceServers: iceServers(account, secret) },
      },
      delegate: {
        onInvite: (invitation) => this.onInvite(account, invitation),
        onNotify: (notification) => this.onMessageWaiting(account.id, notification),
        onDisconnect: (error) => {
          if (line.closing || line.authBlocked) return;
          void this.releasePresence(account.id);
          if (line.probing || !retryOnDrop) {
            finish("failed");
            return;
          }
          this.armRetry(account.id, error ? "The signaling connection dropped." : "Disconnected.");
        },
      },
    });
    const registerer = new Registerer(userAgent, {
      expires: account.expires,
      refreshFrequency: 80,
      logConfiguration: false,
      registrar: UserAgent.makeURI(`sip:${account.domain}`),
    });
    line.userAgent = userAgent;
    line.registerer = registerer;
    registerer.stateChange.addListener((state) => {
      if (line.closing) return;
      if (state === RegistererState.Registered) {
        this.markRegistered(line);
        finish("registered");
      } else if (state === RegistererState.Unregistered && !line.authBlocked && !line.closing) {
        void this.releasePresence(account.id);
        if (line.probing || !retryOnDrop) {
          finish("failed");
          return;
        }
        this.armRetry(account.id, "Registration ended.");
      }
    });
    try {
      await userAgent.start();
      await registerer.register({
        requestDelegate: {
          onAccept: () => {
            if (line.closing) return;
            this.markRegistered(line);
            finish("registered");
          },
          onReject: (response) => {
            const code = response.message.statusCode ?? 0;
            const detail = explainSipStatus(code, response.message.reasonPhrase);
            void this.releasePresence(account.id);
            if (isAuthFailure(code)) {
              line.authBlocked = true;
              this.setLine(account.id, "auth-failed", detail);
              finish("auth-failed");
              return;
            }
            this.setLine(account.id, "unregistered", detail);
            if (!line.probing && retryOnDrop) this.armRetry(account.id, detail);
            finish("failed");
          },
        },
      });
    } catch (error) {
      if (line.closing) return "failed";
      void this.releasePresence(account.id);
      const detail = error instanceof Error ? error.message : "Registration failed.";
      this.setLine(account.id, "unregistered", detail);
      finish("failed");
    }
    const timer = setTimeout(() => finish("failed"), (connectionTimeout + 4) * 1000);
    const result = await outcome;
    clearTimeout(timer);
    return result;
  }

  private async stopAttempt(line: Line): Promise<void> {
    const agent = line.userAgent;
    line.userAgent = undefined;
    line.registerer = undefined;
    if (agent && agent.state === UserAgentState.Started) {
      await Promise.race([
        agent.stop().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 800)),
      ]);
    }
    await window.sipDesktop.bridge.stop(line.account.id).catch(() => undefined);
  }

  private async unregister(accountId: string): Promise<void> {
    const line = this.lines.get(accountId);
    if (!line) {
      await this.releasePresence(accountId);
      await window.sipDesktop.bridge.stop(accountId).catch(() => undefined);
      this.patch({ voicemail: clearMessageWaiting(this.snapshot.voicemail, accountId) });
      return;
    }
    line.closing = true;
    if (line.retryTimer) clearTimeout(line.retryTimer);
    await this.releasePresence(accountId);
    const subscriber = line.subscriber;
    line.subscriber = undefined;
    if (subscriber) {
      await Promise.race([
        subscriber.unsubscribe().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 500)),
      ]);
    }
    const agent = line.userAgent;
    this.lines.delete(accountId);
    if (agent && agent.state === UserAgentState.Started) {
      await Promise.race([
        agent.stop().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    await window.sipDesktop.bridge.stop(accountId).catch(() => undefined);
    this.setLine(accountId, "unregistered", "Unregistered");
    this.lines.delete(accountId);
  }

  private async serverFor(account: SipAccount): Promise<string> {
    if (account.transport === "ws" || account.transport === "wss") return webSocketUrl(account);
    const target = signalingTarget(account);
    const bridge = await window.sipDesktop.bridge.start({
      accountId: account.id,
      transport: account.transport,
      targetHost: target.host,
      targetPort: target.port,
      tlsVerify: true,
      trustedCertificatePem: account.trustedCertificatePem,
      stunServer: account.stunServers[0],
    });
    return bridge.wsUrl;
  }

  private onInvite(account: SipAccount, invitation: Invitation): void {
    const live = this.trackCall(invitation, account, "incoming");
    this.bindMedia(invitation, live.view.id);
    invitation.stateChange.addListener((state) => this.onSessionState(live, state));
    void invitation.progress().catch(() => undefined);
    void window.sipDesktop.notify.incoming({
      callId: live.view.id,
      remoteName: live.view.remoteName,
      remoteNumber: live.view.remoteNumber,
      accountLabel: live.view.accountLabel,
    });
    this.syncTones();
  }

  private trackCall(
    session: Session,
    account: SipAccount,
    direction: CallView["direction"],
    parentCallId?: string,
  ): LiveCall {
    const remote = remoteParty(session);
    const view: CallView = {
      id: session.id,
      accountId: account.id,
      accountLabel: accountLabel(account),
      direction,
      phase: direction === "incoming" ? "ringing" : "connecting",
      remoteNumber: remote.number,
      remoteName: remote.name,
      startedAt: Date.now(),
      muted: false,
      held: false,
      earlyMedia: false,
      ignored: false,
      parentCallId,
    };
    const live: LiveCall = {
      view,
      session,
      account,
      answered: false,
      failed: false,
      transferred: false,
      finishQueued: false,
      finished: false,
      holdClosedMs: 0,
      muteClosedMs: 0,
    };
    this.calls.set(view.id, live);
    this.emitCalls();
    this.records.start({
      localId: view.id,
      callId: crypto.randomUUID(),
      extension: account.username,
      accountId: account.id,
      direction: direction === "incoming" ? "inbound" : "outbound",
      remoteNumber: remote.number,
      remoteDisplayName: remote.displayName,
      startedAt: new Date(view.startedAt).toISOString(),
      sipCallId: sipCallIdOf(session),
      disposition: "ringing",
      hints: parseInviteHints(headerBag(inviteMessage(session)), { localExtension: account.username }),
    });
    return live;
  }

  private onSessionState(live: LiveCall, state: SessionState): void {
    if (state === SessionState.Established) {
      live.answered = true;
      live.disposition = "answered";
      const answeredAt = live.view.answeredAt ?? Date.now();
      this.patchCall(live.view.id, {
        phase: live.view.held ? "held" : "connected",
        answeredAt,
        earlyMedia: false,
      });
      this.records.markAnswered(live.view.id, new Date(answeredAt).toISOString());
      this.publishMetrics(live, answeredAt);
      this.pullRemote(live.session, live.view.id);
      this.noteConferenceEstablished(live);
      this.startQuality(live);
      void window.sipDesktop.notify.dismiss(live.view.id);
    }
    if (state === SessionState.Terminated) this.scheduleFinish(live);
    this.syncTones();
  }

  private scheduleFinish(live: LiveCall): void {
    if (live.finishQueued) return;
    live.finishQueued = true;
    // Two microtasks let a reject/redirect delegate in the same turn set `failed`
    // before the terminal disposition is chosen.
    queueMicrotask(() => {
      queueMicrotask(() => void this.finishCall(live));
    });
  }

  private async finishCall(live: LiveCall): Promise<void> {
    if (live.finished) return;
    live.finished = true;
    this.detachConference(live);
    if (live.qualityTimer) clearInterval(live.qualityTimer);
    if (this.recorder.activeSession()?.callId === live.view.id) {
      try {
        await this.persistRecording();
      } catch (error) {
        this.fail(error, "The recording could not be saved.");
      }
    }
    const disposition = live.disposition ?? (live.view.direction === "incoming" ? "missed" : "cancelled");
    const endedAt = Date.now();
    this.closeIntervals(live, endedAt);
    const answeredAt = live.view.answeredAt;
    const entry: CallLogEntry = {
      id: crypto.randomUUID(),
      direction: live.view.direction,
      disposition,
      remoteNumber: live.view.remoteNumber,
      remoteName: live.view.remoteName,
      accountId: live.account.id,
      accountLabel: live.view.accountLabel,
      startedAt: live.view.startedAt,
      answeredAt,
      endedAt,
      durationSec: answeredAt ? Math.max(0, Math.round((endedAt - answeredAt) / 1000)) : 0,
    };
    this.records.markEnded(live.view.id, {
      endedAt: new Date(endedAt).toISOString(),
      answered: live.answered,
      transferred: live.transferred,
      failed: live.failed,
      metrics: measuredSeconds(this.callTiming(live, endedAt, true), endedAt),
    });
    this.calls.delete(live.view.id);
    for (const other of this.calls.values()) {
      if (other.view.consultCallId === live.view.id) this.patchCall(other.view.id, { consultCallId: undefined });
    }
    this.emitCalls();
    this.syncTones();
    try {
      const result = await window.sipDesktop.history.add(entry);
      this.patch({
        history: result.history,
        settings: { ...this.snapshot.settings, missedCount: result.missedCount },
      });
    } catch (error) {
      this.fail(error, "The call could not be saved to history.");
    }
    await window.sipDesktop.notify.dismiss(live.view.id).catch(() => undefined);
  }

  private persistRecording(): Promise<void> {
    if (this.recordingSave) return this.recordingSave;
    const pending = this.writeRecording().finally(() => {
      if (this.recordingSave === pending) this.recordingSave = null;
    });
    this.recordingSave = pending;
    return pending;
  }

  private async writeRecording(): Promise<void> {
    try {
      const stopped = await this.recorder.stop(Date.now());
      const bytes = new Uint8Array(await stopped.blob.arrayBuffer());
      const saved = await window.sipDesktop.recordings.save({ fileName: stopped.recording.fileName, bytes });
      const recordings = [saved.file, ...this.snapshot.recordings.filter((file) => file.path !== saved.file.path)].slice(0, 50);
      this.patch({ recording: null, recordings, recordingsDirectory: saved.directory });
    } catch (error) {
      this.patch({ recording: this.recorder.activeSession() });
      throw error;
    }
  }

  private noteEarlyMedia(callId: string): void {
    const live = this.calls.get(callId);
    if (!live || live.earlyMediaAt !== undefined) return;
    live.earlyMediaAt = Date.now();
  }

  private closeIntervals(live: LiveCall, at: number): void {
    if (live.holdStartedAt !== undefined) {
      live.holdClosedMs += Math.max(0, at - live.holdStartedAt);
      live.holdStartedAt = undefined;
    }
    if (live.muteStartedAt !== undefined) {
      live.muteClosedMs += Math.max(0, at - live.muteStartedAt);
      live.muteStartedAt = undefined;
    }
  }

  private callTiming(live: LiveCall, at: number, ended: boolean): CallTiming {
    return {
      startedAtMs: live.view.startedAt,
      answeredAtMs: live.answered ? live.view.answeredAt : undefined,
      endedAtMs: ended ? at : undefined,
      earlyMediaAtMs: live.earlyMediaAt,
      holdStartedAtMs: live.holdStartedAt,
      holdClosedMs: live.holdClosedMs,
      muteStartedAtMs: live.muteStartedAt,
      muteClosedMs: live.muteClosedMs,
    };
  }

  private publishMetrics(live: LiveCall, at: number): void {
    this.records.noteMetrics(live.view.id, measuredSeconds(this.callTiming(live, at, false), at));
  }

  private bindMedia(session: Session, callId: string): void {
    const previous = session.delegate;
    session.delegate = {
      ...previous,
      onSessionDescriptionHandler: (handler, provisional) => {
        previous?.onSessionDescriptionHandler?.(handler, provisional);
        this.watchHandler(handler, callId, provisional);
      },
    };
    if (session.sessionDescriptionHandler) {
      this.watchHandler(session.sessionDescriptionHandler, callId, session.state !== SessionState.Established);
    }
  }

  private watchHandler(handler: SessionDescriptionHandler, callId: string, provisional: boolean): void {
    const web = handler as Web.SessionDescriptionHandler;
    const play = () => this.pullRemoteFrom(web, callId, provisional);
    play();
    web.remoteMediaStream.addEventListener("addtrack", play);
    web.peerConnection?.addEventListener("track", play);
  }

  private pullRemote(session: Session, callId: string): void {
    const handler = webHandler(session);
    if (handler) this.pullRemoteFrom(handler, callId, session.state !== SessionState.Established);
  }

  private pullRemoteFrom(handler: Web.SessionDescriptionHandler, callId: string, provisional: boolean): void {
    const stream = handler.remoteMediaStream;
    if (stream.getAudioTracks().length === 0) return;
    if (this.conferenceOwnsPlayback(callId)) {
      const anchor = this.conferenceAnchor(callId);
      if (anchor?.view.conference && usesLocalMix(anchor.view.conference)) {
        void this.refreshConferenceMix(anchor).catch((error) => this.fail(error, "The conference audio could not be mixed."));
      }
      this.syncTones();
      return;
    }
    void this.audio.attachRemote(stream);
    if (provisional) {
      this.noteEarlyMedia(callId);
      this.patchCall(callId, { earlyMedia: true });
    }
    this.syncTones();
  }

  private startQuality(live: LiveCall): void {
    if (live.qualityTimer) clearInterval(live.qualityTimer);
    const sample = () => void this.sampleQuality(live);
    sample();
    live.qualityTimer = setInterval(sample, 1000);
  }

  private async sampleQuality(live: LiveCall): Promise<void> {
    const peer = webHandler(live.session)?.peerConnection;
    if (!peer) return;
    const stats = await peer.getStats();
    let lost = 0;
    let received = 0;
    let jitter = 0;
    let rtt = 0;
    stats.forEach((report) => {
      const stat = report as {
        type: string;
        kind?: string;
        packetsLost?: number;
        packetsReceived?: number;
        jitter?: number;
        state?: string;
        nominated?: boolean;
        currentRoundTripTime?: number;
      };
      if (stat.type === "inbound-rtp" && stat.kind === "audio") {
        lost = stat.packetsLost ?? 0;
        received = stat.packetsReceived ?? 0;
        jitter = (stat.jitter ?? 0) * 1000;
      }
      if (stat.type === "candidate-pair" && stat.state === "succeeded" && stat.nominated) {
        rtt = (stat.currentRoundTripTime ?? 0) * 1000;
      }
    });
    const total = lost + received;
    this.patchCall(live.view.id, {
      quality: {
        lossPct: total > 0 ? (lost / total) * 100 : 0,
        jitterMs: jitter,
        rttMs: rtt,
      },
    });
  }

  private syncTones(): void {
    const views = [...this.calls.values()].map((call) => call.view);
    const incoming = views.some((call) => call.direction === "incoming" && call.phase === "ringing" && !call.ignored);
    const ringback = views.some(
      (call) =>
        call.direction === "outgoing" &&
        call.phase === "ringing" &&
        !call.earlyMedia &&
        !this.conferenceOwnsPlayback(call.id),
    );
    if (incoming) this.audio.playRingtone();
    else this.audio.stopRingtone();
    if (ringback && !incoming) this.audio.playRingback();
    else this.audio.stopRingback();
    const hearing = views.some((call) => call.earlyMedia || call.phase === "connected" || call.phase === "held");
    if (!hearing) this.audio.detachRemote();
  }

  private armRetry(accountId: string, reason: string): void {
    const line = this.lines.get(accountId);
    if (!line || line.authBlocked || line.closing || !line.account.enabled || line.retryTimer) return;
    line.attempt += 1;
    const delay = Math.min(60_000, 1000 * 2 ** Math.min(line.attempt, 6)) + Math.floor(Math.random() * 400);
    this.setLine(accountId, "unregistered", `${reason} Retrying in ${Math.ceil(delay / 1000)}s.`);
    line.retryTimer = setTimeout(() => {
      line.retryTimer = undefined;
      void this.register(line.account);
    }, delay);
  }

  private ensureLine(account: SipAccount): Line {
    const existing = this.lines.get(account.id);
    if (existing) {
      existing.account = account;
      return existing;
    }
    const line: Line = { account, attempt: 0, authBlocked: false, closing: false, probing: false };
    this.lines.set(account.id, line);
    return line;
  }

  private onRegistered(accountId: string): void {
    const line = this.lines.get(accountId);
    const userAgent = line?.userAgent;
    if (!line || !userAgent || line.closing || userAgent.state !== UserAgentState.Started) return;
    this.presenceOpen.add(accountId);
    this.presenceWatch.arm(
      userAgent,
      this.presenceBook
        .list()
        .filter((item) => item.accountId === accountId)
        .map((item) => ({ id: item.id, extension: item.extension, domain: line.account.domain })),
    );
  }

  private releasePresence(accountId: string): Promise<void> {
    this.presenceOpen.delete(accountId);
    const ids = this.presenceBook
      .list()
      .filter((item) => item.accountId === accountId)
      .map((item) => item.id);
    return this.presenceWatch.drop(ids).then(() => {
      if (this.presenceOpen.has(accountId)) return;
      this.presenceBook.noteUnregistered(accountId);
      this.publishExtensions();
    });
  }

  private publishExtensions(): void {
    this.patch({ extensions: this.presenceBook.list() });
  }

  private setLine(accountId: string, state: LineState, detail: string): void {
    const lines = this.lineViews().filter((line) => line.accountId !== accountId);
    if (this.lines.has(accountId) || state !== "unregistered") lines.push({ accountId, state, detail });
    else if (state === "unregistered") lines.push({ accountId, state, detail });
    const voicemail =
      state === "registered" ? this.snapshot.voicemail : clearMessageWaiting(this.snapshot.voicemail, accountId);
    this.patch({ lines, voicemail });
  }

  private markRegistered(line: Line, restartSubscription = false): void {
    if (line.closing) return;
    line.attempt = 0;
    this.setLine(line.account.id, "registered", `Registered · ${line.account.transport.toUpperCase()}`);
    this.ensureMessageWaiting(line, restartSubscription);
    this.onRegistered(line.account.id);
  }

  private ensureMessageWaiting(line: Line, restart = false): void {
    if (line.closing || !line.userAgent) return;
    const current = line.subscriber;
    if (current && !restart && current.state !== SubscriptionState.Terminated) return;
    if (current) {
      line.subscriber = undefined;
      void current.unsubscribe().catch(() => undefined);
    }
    try {
      const target = UserAgent.makeURI(`sip:${encodeURIComponent(line.account.username)}@${line.account.domain}`);
      if (!target) return;
      const subscriber = new Subscriber(line.userAgent, target, "message-summary", {
        expires: 3600,
        extraHeaders: ["Accept: application/simple-message-summary"],
      });
      subscriber.delegate = {
        onNotify: (notification) => this.onMessageWaiting(line.account.id, notification),
      };
      line.subscriber = subscriber;
      void subscriber.subscribe();
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Voicemail subscription failed.");
    }
  }

  private onMessageWaiting(accountId: string, notification: Notification): void {
    const request = notification.request;
    const event = request.getHeader("Event")?.split(";")[0]?.trim().toLowerCase() ?? "";
    if (event && event !== "message-summary") {
      void notification.reject({ statusCode: 489, reasonPhrase: "Bad Event" }).catch(() => undefined);
      return;
    }
    void notification.accept().catch(() => undefined);
    const summary = parseMessageWaiting({
      body: request.body,
      messagesWaiting: request.getHeader("Messages-Waiting"),
      voiceMessage: request.getHeader("Voice-Message"),
    });
    if (!summary) return;
    const line = this.lines.get(accountId);
    const registered = this.snapshot.lines.some((item) => item.accountId === accountId && item.state === "registered");
    if (!line || line.closing || !registered) return;
    this.patch({ voicemail: applyMessageWaiting(this.snapshot.voicemail, accountId, summary) });
  }

  private lineViews(): LineStatus[] {
    return this.snapshot.lines;
  }

  private accountFor(accountId?: string): SipAccount | undefined {
    const id = accountId || this.snapshot.settings.activeAccountId || this.accounts.find((item) => item.enabled)?.id;
    return this.accounts.find((account) => account.id === id);
  }

  private noteCallHints(live: LiveCall, message: { headers: Record<string, Array<string | { raw: string }>> }): void {
    this.records.noteHints(
      live.view.id,
      parseInviteHints(headerBag(message), { localExtension: live.account.username }),
    );
  }

  private patchCall(callId: string, patch: Partial<CallView>): void {
    const live = this.calls.get(callId);
    if (!live) return;
    live.view = { ...live.view, ...patch };
    if ("conference" in patch && patch.conference === undefined) delete live.view.conference;
    this.emitCalls();
  }

  private emitCalls(): void {
    this.patch({ calls: [...this.calls.values()].map((call) => call.view) });
  }

  private patch(partial: Partial<SoftphoneSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...partial };
    for (const listener of this.listeners) listener();
  }

  private fail(error: unknown, fallback: string): void {
    this.patch({ error: error instanceof Error ? error.message : fallback });
  }

  private enqueue(task: () => Promise<void>): void {
    this.chain = this.chain.then(task).catch((error) => this.fail(error, "The phone hit an unexpected error."));
  }
}

function replaceOutbound(session: Session, track: MediaStreamTrack): Promise<void> {
  const sender = audioSender(session);
  if (!sender) return Promise.reject(new Error("This call has no audio to conference."));
  if (sender.track === track) return Promise.resolve();
  return sender.replaceTrack(track);
}

function audioSender(session: Session): RTCRtpSender | undefined {
  return webHandler(session)?.peerConnection?.getSenders().find((sender) => sender.track?.kind === "audio");
}

function mediaOptions(audio: AudioManager, hold = false) {
  return { constraints: audio.constraints(), iceGatheringTimeout: 4000, hold };
}

function webHandler(session?: Session): Web.SessionDescriptionHandler | undefined {
  return session?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
}

function liveAudio(stream: MediaStream | null | undefined): MediaStream | null {
  if (!stream) return null;
  return stream.getAudioTracks().some((track) => track.readyState === "live") ? stream : null;
}

function remoteParty(session: Session): { name: string; number: string; displayName?: string } {
  const identity = session.remoteIdentity;
  const number = decodeURIComponent(identity.uri.user || identity.uri.host || "Unknown");
  const displayName = identity.displayName?.trim() || undefined;
  const name = displayName || number;
  return { name, number, displayName };
}

function sipCallIdOf(session: Session): string | undefined {
  if (session instanceof Invitation || session instanceof Inviter) return session.request.callId || undefined;
  return undefined;
}

function inviteMessage(session: Session): { headers: Record<string, Array<string | { raw: string }>> } | undefined {
  if (session instanceof Invitation || session instanceof Inviter) return session.request;
  return undefined;
}

function headerBag(message: { headers: Record<string, Array<string | { raw: string }>> } | undefined): HeaderBag {
  if (!message) return {};
  const bag: HeaderBag = {};
  for (const [name, values] of Object.entries(message.headers)) {
    bag[name] = values.map((value) => (typeof value === "string" ? value : value.raw));
  }
  return bag;
}

function iceServers(account: SipAccount, secret: AccountSecret): RTCIceServer[] {
  const servers: RTCIceServer[] = account.stunServers.filter(Boolean).map((urls) => ({ urls }));
  if (account.turnUrls.length > 0 && secret.turnCredential) {
    servers.push({
      urls: account.turnUrls,
      username: secret.turnUsername,
      credential: secret.turnCredential,
    });
  }
  return servers;
}
