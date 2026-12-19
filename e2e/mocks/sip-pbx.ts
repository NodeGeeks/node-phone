import dgram from "node:dgram";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { newChallenge, verifyDigest, wwwAuthenticate, type DigestChallenge } from "./digest";
import {
  addTag,
  contactUri,
  copyVias,
  cseqMethod,
  cseqNumber,
  eventPackage,
  expiresOf,
  header,
  headerTag,
  headerUser,
  parseSip,
  randomToken,
  serialize,
  sipUser,
  type ParsedSipMessage,
} from "./sip";

export type PresenceLamp = "idle" | "ringing" | "on-call";

interface Peer {
  send(raw: string): void;
  close(): void;
}

interface Binding {
  user: string;
  contact: string;
  peer: Peer;
  expiresAt: number;
}

interface Subscription {
  id: string;
  user: string;
  watcher: string;
  event: string;
  callId: string;
  from: string;
  to: string;
  peer: Peer;
  localTag: string;
  remoteTag: string;
  notifyCseq: number;
}

interface InviteLeg {
  callId: string;
  from: string;
  to: string;
  peer: Peer;
  invite: ParsedSipMessage;
  inviteRaw: string;
  localTag: string;
}

interface BridgedCall {
  id: string;
  caller: InviteLeg;
  callee?: InviteLeg;
  target: string;
  answered: boolean;
}

export interface SipPbxOptions {
  domain?: string;
  realm?: string;
  users?: Record<string, string>;
}

/**
 * Loopback SIP registrar, proxy, and event server for the end-to-end suite.
 *
 * Signaling follows:
 * - RFC 3261 SIP (REGISTER, INVITE, ACK, BYE, CANCEL, OPTIONS, INFO)
 * - RFC 2617 / RFC 7616 HTTP Digest
 * - RFC 7118 SIP over WebSocket
 * - RFC 6665 / RFC 3842 message-summary (voicemail waiting)
 * - RFC 4235 dialog-info and RFC 3856 presence
 * - RFC 3515 REFER
 * - RFC 4733 is left to the endpoints; this mock only relays SDP
 *
 * Media stays peer-to-peer between the registered user agents.
 * This is a test mock. It is not a deployed PBX.
 */
export class MockSipPbx {
  readonly domain: string;
  readonly realm: string;
  readonly users: Record<string, string>;
  wsPort = 0;
  udpPort = 0;
  private challenge: DigestChallenge;
  private wss?: WebSocketServer;
  private http?: ReturnType<typeof createServer>;
  private udp?: dgram.Socket;
  private readonly bindings = new Map<string, Binding>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly calls = new Map<string, BridgedCall>();
  private readonly callByLeg = new Map<string, string>();
  private readonly voicemail = new Map<string, { waiting: boolean; newCount: number; oldCount: number }>();
  private readonly lamps = new Map<string, PresenceLamp>();
  private readonly inviteHeaders = new Map<string, Array<[string, string]>>();
  private readonly registerRejects = new Map<string, number>();

  constructor(options: SipPbxOptions = {}) {
    this.domain = options.domain ?? "127.0.0.1";
    this.realm = options.realm ?? "nodephone.test";
    this.users = {
      "1001": "secret-1001",
      "1002": "secret-1002",
      "1003": "secret-1003",
      "1004": "secret-1004",
      "*97": "secret-voicemail",
      ...options.users,
    };
    this.challenge = newChallenge(this.realm);
  }

  get wsUrl(): string {
    return `ws://127.0.0.1:${this.wsPort}`;
  }

  registeredUsers(): string[] {
    const now = Date.now();
    return [...this.bindings.values()].filter((item) => item.expiresAt > now).map((item) => item.user);
  }

  setVoicemail(user: string, counts: { waiting: boolean; newCount: number; oldCount: number }): void {
    this.voicemail.set(user, counts);
    this.notifyUser(user, "message-summary");
  }

  setPresence(user: string, state: PresenceLamp): void {
    this.lamps.set(user, state);
    this.notifyUser(user, "dialog");
    this.notifyUser(user, "presence");
  }

  sendOutOfDialogNotify(user: string, event: string): void {
    for (const binding of this.bindings.values()) {
      if (binding.user !== user) continue;
      const notify = serialize(`NOTIFY sip:${user}@${this.domain} SIP/2.0`, [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", `<sip:pbx@${this.domain}>;tag=${randomToken("from-")}`],
        ["To", `<sip:${user}@${this.domain}>`],
        ["Call-ID", randomToken("ood-")],
        ["CSeq", "1 NOTIFY"],
        ["Event", event],
        ["Content-Type", "application/pidf+xml"],
      ], "<presence/>");
      binding.peer.send(notify);
    }
  }

  sendForeignNotify(user: string): void {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.user !== user || subscription.event !== "message-summary") continue;
      subscription.notifyCseq += 1;
      const notify = serialize(`NOTIFY sip:${subscription.watcher}@${this.domain} SIP/2.0`, [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", subscription.from],
        ["To", subscription.to],
        ["Call-ID", subscription.callId],
        ["CSeq", `${subscription.notifyCseq} NOTIFY`],
        ["Event", "presence"],
        ["Subscription-State", "active;expires=300"],
        ["Contact", `<sip:pbx@127.0.0.1:${this.wsPort};transport=ws>`],
        ["Content-Type", "application/pidf+xml"],
      ], "<presence/>");
      subscription.peer.send(notify);
    }
  }

  rejectRegister(user: string, status: number): void {
    this.registerRejects.set(user, status);
  }

  acceptRegister(user: string): void {
    this.registerRejects.delete(user);
  }

  dropUser(user: string): void {
    const binding = this.bindings.get(user);
    this.bindings.delete(user);
    binding?.peer.close();
  }

  setInviteHeaders(user: string, headers: Array<[string, string]>): void {
    this.inviteHeaders.set(user, headers);
  }

  async start(): Promise<void> {
    await this.listenWebSocket();
    await this.listenUdp();
  }

  async stop(): Promise<void> {
    this.wss?.close();
    this.wss = undefined;
    const http = this.http;
    this.http = undefined;
    if (http) {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
    const udp = this.udp;
    this.udp = undefined;
    if (udp) await new Promise<void>((resolve) => udp.close(() => resolve()));
    this.bindings.clear();
    this.subscriptions.clear();
    this.calls.clear();
    this.callByLeg.clear();
  }

  private async listenWebSocket(): Promise<void> {
    const http = createServer();
    this.http = http;
    const wss = new WebSocketServer({
      server: http,
      handleProtocols: (protocols) => (protocols.has("sip") ? "sip" : false),
    });
    this.wss = wss;
    wss.on("connection", (socket) => {
      const peer: Peer = {
        send: (raw) => {
          if (socket.readyState === socket.OPEN) socket.send(raw);
        },
        close: () => socket.close(),
      };
      socket.on("message", (data) => {
        const raw = typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8");
        this.onMessage(raw, peer);
      });
      socket.on("close", () => this.dropPeer(peer));
    });
    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => {
        http.off("error", reject);
        const address = http.address();
        this.wsPort = address && typeof address === "object" ? address.port : 0;
        resolve();
      });
    });
  }

  private async listenUdp(): Promise<void> {
    const socket = dgram.createSocket("udp4");
    this.udp = socket;
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, "127.0.0.1", () => {
        socket.off("error", reject);
        const address = socket.address();
        this.udpPort = address.port;
        resolve();
      });
    });
    socket.on("message", (message, rinfo) => {
      const peer: Peer = {
        send: (raw) => socket.send(raw, rinfo.port, rinfo.address),
        close: () => undefined,
      };
      this.onMessage(message.toString("utf8"), peer);
    });
  }

  private dropPeer(peer: Peer): void {
    for (const [user, binding] of this.bindings) {
      if (binding.peer === peer) {
        this.bindings.delete(user);
        if (process.env.SIP_TRACE) console.error(`[sip-pbx] dropped ${user}`);
      }
    }
  }

  private onMessage(raw: string, peer: Peer): void {
    const message = parseSip(raw);
    if (process.env.SIP_TRACE) {
      const label = message?.isRequest ? message.method : `SIP ${message?.statusCode ?? "?"}`;
      const user = message ? headerUser(header(message, "from")) : "";
      const auth = message ? (header(message, "authorization") ? "auth" : "noauth") : "";
      console.error(`[sip-pbx] ${label ?? "unparsed"} ${user} ${auth}`.trim());
    }
    if (!message) return;
    if (message.isRequest) this.onRequest(message, raw, peer);
    else this.onResponse(message, raw, peer);
  }

  private onRequest(message: ParsedSipMessage, raw: string, peer: Peer): void {
    const method = message.method ?? "";
    if (method === "ACK") {
      this.forwardAck(message);
      return;
    }
    if (method !== "CANCEL" && method !== "OPTIONS" && !this.authorized(message)) {
      this.reply(peer, message, 401, "Unauthorized", [["WWW-Authenticate", wwwAuthenticate(this.challenge)]]);
      return;
    }
    switch (method) {
      case "REGISTER":
        this.onRegister(message, peer);
        return;
      case "INVITE":
        this.onInvite(message, raw, peer);
        return;
      case "BYE":
        this.onBye(message, peer);
        return;
      case "CANCEL":
        this.onCancel(message, peer);
        return;
      case "SUBSCRIBE":
        this.onSubscribe(message, peer);
        return;
      case "NOTIFY":
        this.reply(peer, message, 200, "OK");
        return;
      case "INFO":
      case "UPDATE":
      case "PRACK":
      case "REFER":
        this.onMidDialog(message, raw, peer);
        return;
      case "OPTIONS":
        this.reply(peer, message, 200, "OK", [["Allow", "INVITE, ACK, CANCEL, BYE, OPTIONS, REGISTER, SUBSCRIBE, NOTIFY, INFO, REFER"]]);
        return;
      default:
        this.reply(peer, message, 405, "Method Not Allowed");
    }
  }

  private authorized(message: ParsedSipMessage): boolean {
    const user = headerUser(header(message, "from")) || headerUser(header(message, "to"));
    const password = this.users[user];
    if (!password) return false;
    return verifyDigest({
      authorization: header(message, "authorization"),
      method: message.method ?? "",
      password,
      challenge: this.challenge,
    });
  }

  private onRegister(message: ParsedSipMessage, peer: Peer): void {
    const user = headerUser(header(message, "to")) || sipUser(message.requestUri);
    const expires = expiresOf(message);
    if (process.env.SIP_TRACE) {
      console.error(`[sip-pbx] register ${user} expires=${expires} contact=${contactUri(message)}`);
    }
    const rejected = this.registerRejects.get(user);
    if (rejected) {
      this.reply(peer, message, rejected, "Unavailable");
      return;
    }
    if (expires <= 0) this.bindings.delete(user);
    else {
      this.bindings.set(user, {
        user,
        contact: contactUri(message),
        peer,
        expiresAt: Date.now() + expires * 1000,
      });
    }
    if (process.env.SIP_TRACE) console.error(`[sip-pbx] bound ${this.registeredUsers().join(",")}`);
    this.reply(peer, message, 200, "OK", [
      ["Contact", header(message, "contact") ?? `<sip:${user}@${this.domain}>`],
      ["Expires", String(Math.max(0, expires))],
    ]);
  }

  private onInvite(message: ParsedSipMessage, raw: string, peer: Peer): void {
    const callId = header(message, "call-id") ?? "";
    const existingId = this.callByLeg.get(callId);
    if (existingId) {
      this.forwardReinvite(existingId, message, raw, peer);
      return;
    }
    const target = sipUser(message.requestUri) || headerUser(header(message, "to"));
    const callerUser = headerUser(header(message, "from"));
    this.reply(peer, message, 100, "Trying");
    if (target === "1302") {
      this.reply(peer, message, 302, "Moved Temporarily", [["Contact", `<sip:1002@${this.domain}>`]]);
      return;
    }
    const binding = this.bindings.get(target);
    if (!binding || binding.expiresAt <= Date.now()) {
      this.reply(peer, message, 404, "Not Found");
      return;
    }
    const id = randomToken("call-");
    const callerTag = headerTag(header(message, "to")) || randomToken("pbx");
    const bridged: BridgedCall = {
      id,
      target,
      answered: false,
      caller: {
        callId,
        from: header(message, "from") ?? "",
        to: addTag(header(message, "to") ?? "", callerTag),
        peer,
        invite: message,
        inviteRaw: raw,
        localTag: callerTag,
      },
    };
    this.calls.set(id, bridged);
    this.callByLeg.set(callId, id);
    this.lamps.set(callerUser, "ringing");
    this.lamps.set(target, "ringing");
    this.notifyUser(callerUser, "dialog");
    this.notifyUser(target, "dialog");

    const calleeCallId = randomToken("b2b-");
    const calleeFromTag = randomToken("from-");
    const extra = this.inviteHeaders.get(target) ?? [];
    const inviteHeaders: Array<[string, string]> = [
      ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
      ["From", `<sip:${callerUser}@${this.domain}>;tag=${calleeFromTag}`],
      ["To", `<sip:${target}@${this.domain}>`],
      ["Call-ID", calleeCallId],
      ["CSeq", "1 INVITE"],
      ["Contact", `<sip:pbx@127.0.0.1:${this.wsPort};transport=ws>`],
      ["Max-Forwards", "70"],
      ["Content-Type", header(message, "content-type") ?? "application/sdp"],
      ...extra,
    ];
    const inviteRaw = serialize(`INVITE sip:${target}@${this.domain} SIP/2.0`, inviteHeaders, message.body);
    const calleeInvite = parseSip(inviteRaw);
    if (!calleeInvite) {
      this.reply(peer, message, 500, "Server Internal Error");
      return;
    }
    bridged.callee = {
      callId: calleeCallId,
      from: `<sip:${callerUser}@${this.domain}>;tag=${calleeFromTag}`,
      to: `<sip:${target}@${this.domain}>`,
      peer: binding.peer,
      invite: calleeInvite,
      inviteRaw,
      localTag: calleeFromTag,
    };
    this.callByLeg.set(calleeCallId, id);
    binding.peer.send(inviteRaw);
  }

  private onResponse(message: ParsedSipMessage, raw: string, _peer: Peer): void {
    const callId = header(message, "call-id") ?? "";
    const bridgedId = this.callByLeg.get(callId);
    if (!bridgedId) return;
    const bridged = this.calls.get(bridgedId);
    if (!bridged?.callee) return;
    const status = message.statusCode ?? 0;
    const method = cseqMethod(message);
    if (method !== "INVITE" && method !== "BYE" && method !== "INFO" && method !== "REFER" && method !== "UPDATE") return;

    if (callId === bridged.callee.callId && method === "INVITE") {
      if (status === 100) return;
      if (headerTag(header(message, "to"))) bridged.callee.to = header(message, "to") ?? bridged.callee.to;
      const extra: Array<[string, string]> = [];
      if (message.body) extra.push(["Content-Type", header(message, "content-type") ?? "application/sdp"]);
      if (status >= 180 && status < 200) {
        extra.push(["Contact", `<sip:${bridged.target}@${this.domain}>`]);
        this.reply(bridged.caller.peer, bridged.caller.invite, status, reasonOf(message), extra, message.body, bridged.caller.to);
        return;
      }
      if (status >= 200 && status < 300) {
        bridged.answered = true;
        this.lamps.set(bridged.target, "on-call");
        this.lamps.set(headerUser(bridged.caller.from), "on-call");
        this.notifyUser(bridged.target, "dialog");
        extra.push(["Contact", `<sip:${bridged.target}@${this.domain}>`]);
        this.reply(bridged.caller.peer, bridged.caller.invite, status, reasonOf(message), extra, message.body, bridged.caller.to);
        return;
      }
      if (status >= 300) {
        this.reply(bridged.caller.peer, bridged.caller.invite, status, reasonOf(message), extra, message.body, bridged.caller.to);
        this.endCall(bridged);
      }
      return;
    }

    if (callId === bridged.caller.callId && method === "INVITE" && status >= 200) {
      return;
    }

    if (method === "BYE" || method === "INFO" || method === "REFER" || method === "UPDATE") {
      const other = callId === bridged.caller.callId ? bridged.callee : bridged.caller;
      if (!other) return;
      other.peer.send(raw.replace(callId, other.callId));
    }
  }

  private forwardAck(message: ParsedSipMessage): void {
    const callId = header(message, "call-id") ?? "";
    const bridged = this.calls.get(this.callByLeg.get(callId) ?? "");
    if (!bridged?.callee || callId !== bridged.caller.callId) return;
    const ack = serialize(
      `ACK sip:${bridged.target}@${this.domain} SIP/2.0`,
      [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", bridged.callee.from],
        ["To", bridged.callee.to],
        ["Call-ID", bridged.callee.callId],
        ["CSeq", `${cseqNumber(bridged.callee.invite)} ACK`],
        ["Max-Forwards", "70"],
      ],
      message.body,
    );
    bridged.callee.peer.send(ack);
  }

  private forwardReinvite(id: string, message: ParsedSipMessage, raw: string, peer: Peer): void {
    const bridged = this.calls.get(id);
    if (!bridged?.callee) return;
    const fromCaller = header(message, "call-id") === bridged.caller.callId;
    const source = fromCaller ? bridged.caller : bridged.callee;
    const dest = fromCaller ? bridged.callee : bridged.caller;
    source.invite = message;
    source.inviteRaw = raw;
    source.peer = peer;
    const nextCseq = cseqNumber(message);
    const invite = serialize(
      `INVITE sip:${fromCaller ? bridged.target : headerUser(bridged.caller.from)}@${this.domain} SIP/2.0`,
      [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", dest.from],
        ["To", dest.to],
        ["Call-ID", dest.callId],
        ["CSeq", `${nextCseq} INVITE`],
        ["Contact", `<sip:pbx@127.0.0.1:${this.wsPort};transport=ws>`],
        ["Max-Forwards", "70"],
        ["Content-Type", header(message, "content-type") ?? "application/sdp"],
      ],
      message.body,
    );
    dest.invite = parseSip(invite) ?? dest.invite;
    dest.peer.send(invite);
  }

  private onBye(message: ParsedSipMessage, peer: Peer): void {
    this.reply(peer, message, 200, "OK");
    const callId = header(message, "call-id") ?? "";
    const bridged = this.calls.get(this.callByLeg.get(callId) ?? "");
    if (!bridged) return;
    const other = callId === bridged.caller.callId ? bridged.callee : bridged.caller;
    if (other) {
      const bye = serialize(`BYE sip:${headerUser(other.to) || bridged.target}@${this.domain} SIP/2.0`, [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", other.from],
        ["To", other.to],
        ["Call-ID", other.callId],
        ["CSeq", `${cseqNumber(message) + 1} BYE`],
        ["Max-Forwards", "70"],
      ]);
      other.peer.send(bye);
    }
    this.endCall(bridged);
  }

  private onCancel(message: ParsedSipMessage, peer: Peer): void {
    this.reply(peer, message, 200, "OK");
    const callId = header(message, "call-id") ?? "";
    const bridged = this.calls.get(this.callByLeg.get(callId) ?? "");
    if (!bridged) return;
    this.reply(bridged.caller.peer, bridged.caller.invite, 487, "Request Terminated", [], "", bridged.caller.to);
    if (bridged.callee) {
      const cancel = serialize(`CANCEL sip:${bridged.target}@${this.domain} SIP/2.0`, [
        ["Via", header(bridged.callee.invite, "via") ?? `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", bridged.callee.from],
        ["To", bridged.callee.to],
        ["Call-ID", bridged.callee.callId],
        ["CSeq", "1 CANCEL"],
        ["Max-Forwards", "70"],
      ]);
      bridged.callee.peer.send(cancel);
    }
    this.endCall(bridged);
  }

  private onMidDialog(message: ParsedSipMessage, raw: string, peer: Peer): void {
    const method = message.method ?? "";
    const callId = header(message, "call-id") ?? "";
    const bridged = this.calls.get(this.callByLeg.get(callId) ?? "");
    if (method === "REFER") {
      this.reply(peer, message, 202, "Accepted");
      const notify = serialize(`NOTIFY sip:${headerUser(header(message, "from"))}@${this.domain} SIP/2.0`, [
        ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
        ["From", addTag(header(message, "to") ?? "", headerTag(header(message, "to")) || randomToken("to-"))],
        ["To", header(message, "from") ?? ""],
        ["Call-ID", callId],
        ["CSeq", "2 NOTIFY"],
        ["Event", "refer"],
        ["Subscription-State", "terminated;reason=noresource"],
        ["Content-Type", "message/sipfrag"],
      ], "SIP/2.0 200 OK\r\n");
      peer.send(notify);
      if (bridged) this.endCall(bridged, false);
      return;
    }
    this.reply(peer, message, 200, "OK");
    if (!bridged?.callee) return;
    const other = callId === bridged.caller.callId ? bridged.callee : bridged.caller;
    other.peer.send(
      serialize(
        `${method} sip:${headerUser(other.to) || bridged.target}@${this.domain} SIP/2.0`,
        [
          ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
          ["From", other.from],
          ["To", other.to],
          ["Call-ID", other.callId],
          ["CSeq", `${cseqNumber(message)} ${method}`],
          ["Max-Forwards", "70"],
          ...(header(message, "content-type") ? ([["Content-Type", header(message, "content-type") ?? ""]] as Array<[string, string]>) : []),
        ],
        message.body,
      ),
    );
    void raw;
  }

  private onSubscribe(message: ParsedSipMessage, peer: Peer): void {
    const event = eventPackage(message);
    const target = sipUser(message.requestUri) || headerUser(header(message, "to"));
    if (event === "dialog" && target === "1489") {
      this.reply(peer, message, 489, "Bad Event");
      return;
    }
    const watcher = headerUser(header(message, "from"));
    const expires = expiresOf(message);
    const callId = header(message, "call-id") ?? "";
    const localTag = headerTag(header(message, "to")) || randomToken("sub-");
    const to = addTag(header(message, "to") ?? "", localTag);
    this.reply(peer, message, 200, "OK", [
      ["Contact", `<sip:pbx@127.0.0.1:${this.wsPort};transport=ws>`],
      ["Expires", String(Math.max(0, expires))],
    ], "", to);
    if (expires <= 0) {
      for (const [id, subscription] of this.subscriptions) {
        if (subscription.callId === callId) this.subscriptions.delete(id);
      }
      return;
    }
    const subscription: Subscription = {
      id: randomToken("sub-"),
      user: target,
      watcher,
      event,
      callId,
      from: to,
      to: header(message, "from") ?? "",
      peer,
      localTag,
      remoteTag: headerTag(header(message, "from")),
      notifyCseq: 1,
    };
    this.subscriptions.set(subscription.id, subscription);
    this.sendNotify(subscription);
  }

  private notifyUser(user: string, event: string): void {
    for (const subscription of this.subscriptions.values()) {
      if (subscription.user === user && subscription.event === event) this.sendNotify(subscription);
    }
  }

  private sendNotify(subscription: Subscription): void {
    subscription.notifyCseq += 1;
    const { body, type } = this.notifyBody(subscription);
    const notify = serialize(`NOTIFY sip:${subscription.watcher}@${this.domain} SIP/2.0`, [
      ["Via", `SIP/2.0/WS 127.0.0.1:${this.wsPort};branch=z9hG4bK${randomToken()}`],
      ["From", subscription.from],
      ["To", subscription.to],
      ["Call-ID", subscription.callId],
      ["CSeq", `${subscription.notifyCseq} NOTIFY`],
      ["Event", subscription.event],
      ["Subscription-State", "active;expires=300"],
      ["Contact", `<sip:pbx@127.0.0.1:${this.wsPort};transport=ws>`],
      ["Content-Type", type],
      ...(subscription.event === "message-summary"
        ? ([
            ["Messages-Waiting", this.voicemail.get(subscription.user)?.waiting ? "yes" : "no"],
          ] as Array<[string, string]>)
        : []),
    ], body);
    subscription.peer.send(notify);
  }

  private notifyBody(subscription: Subscription): { body: string; type: string } {
    if (subscription.event === "message-summary") {
      const counts = this.voicemail.get(subscription.user) ?? { waiting: false, newCount: 0, oldCount: 0 };
      return {
        type: "application/simple-message-summary",
        body: `Messages-Waiting: ${counts.waiting ? "yes" : "no"}\r\nVoice-Message: ${counts.newCount}/${counts.oldCount}\r\n`,
      };
    }
    const lamp = this.lamps.get(subscription.user) ?? "idle";
    if (subscription.event === "presence") {
      const busy = lamp === "on-call" || lamp === "ringing";
      return {
        type: "application/pidf+xml",
        body: `<?xml version="1.0"?><presence xmlns="urn:ietf:params:xml:ns:pidf" entity="sip:${subscription.user}@${this.domain}"><tuple id="1"><status><basic>${busy ? "closed" : "open"}</basic>${lamp === "on-call" ? "<ep:on-the-phone xmlns:ep=\"urn:ietf:params:xml:ns:pidf:status:rpid\"/>" : ""}</status></tuple></presence>`,
      };
    }
    const dialogState = lamp === "ringing" ? "early" : lamp === "on-call" ? "confirmed" : "";
    const dialog = dialogState ? `<dialog id="1"><state>${dialogState}</state></dialog>` : "";
    return {
      type: "application/dialog-info+xml",
      body: `<?xml version="1.0"?><dialog-info xmlns="urn:ietf:params:xml:ns:dialog-info" version="1" state="full" entity="sip:${subscription.user}@${this.domain}">${dialog}</dialog-info>`,
    };
  }

  private endCall(bridged: BridgedCall, updateLamp = true): void {
    this.calls.delete(bridged.id);
    this.callByLeg.delete(bridged.caller.callId);
    if (bridged.callee) this.callByLeg.delete(bridged.callee.callId);
    if (!updateLamp) return;
    const caller = headerUser(bridged.caller.from);
    this.lamps.set(caller, "idle");
    this.lamps.set(bridged.target, "idle");
    this.notifyUser(caller, "dialog");
    this.notifyUser(bridged.target, "dialog");
  }

  private reply(
    peer: Peer,
    request: ParsedSipMessage,
    status: number,
    reason: string,
    extra: Array<[string, string]> = [],
    body = "",
    toOverride?: string,
  ): void {
    const to = toOverride ?? addTag(header(request, "to") ?? "", randomToken("to-"));
    const headers: Array<[string, string]> = [
      ...copyVias(request),
      ["From", header(request, "from") ?? ""],
      ["To", to],
      ["Call-ID", header(request, "call-id") ?? ""],
      ["CSeq", header(request, "cseq") ?? ""],
      ...extra,
    ];
    if (body) headers.push(["Content-Type", extra.find(([name]) => name === "Content-Type")?.[1] ?? "application/sdp"]);
    peer.send(serialize(`SIP/2.0 ${status} ${reason}`, headers, body));
  }
}

function reasonOf(message: ParsedSipMessage): string {
  return message.startLine.replace(/^SIP\/2\.0\s+\d+\s+/i, "") || "OK";
}
