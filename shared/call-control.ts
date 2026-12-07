/**
 * Local call-control API. Other programs on this computer send HTTP to
 * 127.0.0.1. The phone executes the command. This module has no I/O.
 */

import type { ConferencePartyStatus, ConferenceRole, ConferenceState } from "./conference";

export interface CallControlLine {
  state: "unregistered" | "registering" | "registered" | "auth-failed";
  detail: string;
}

export interface CallControlAccount {
  id: string;
  displayName: string;
  username: string;
  domain: string;
  enabled: boolean;
  line: CallControlLine | null;
}

export interface CallControlCall {
  id: string;
  accountId: string;
  accountLabel: string;
  direction: "incoming" | "outgoing";
  phase: "idle" | "ringing" | "connecting" | "connected" | "held";
  remoteNumber: string;
  remoteName: string;
  startedAt: number;
  answeredAt?: number;
  muted: boolean;
  held: boolean;
  earlyMedia: boolean;
  ignored: boolean;
  parentCallId?: string;
  consultCallId?: string;
  conference?: ConferenceState;
}

export interface CallControlState {
  ready: boolean;
  activeAccountId: string | null;
  accounts: CallControlAccount[];
  calls: CallControlCall[];
}

export type CallControlCommand =
  | { type: "dial"; number: string; accountId?: string }
  | { type: "answer"; callId: string }
  | { type: "decline"; callId: string }
  | { type: "ignore"; callId: string }
  | { type: "hangup"; callId: string }
  | { type: "hold"; callId: string }
  | { type: "resume"; callId: string }
  | { type: "mute"; callId: string; muted: boolean }
  | { type: "dtmf"; callId: string; tones: string }
  | { type: "blindTransfer"; callId: string; target: string }
  | { type: "beginAttendedTransfer"; callId: string; target: string }
  | { type: "completeAttendedTransfer"; callId: string }
  | { type: "cancelAttendedTransfer"; callId: string }
  | { type: "addConferenceParty"; callId: string; number: string }
  | { type: "dropConferenceParty"; callId: string }
  | { type: "selectAccount"; accountId: string };

export interface CallControlResponse {
  status: number;
  body: Record<string, unknown>;
}

export interface ControlledPhone {
  ready: boolean;
  accountIds: ReadonlySet<string>;
  callIds: ReadonlySet<string>;
  dial(number: string, accountId?: string): Promise<string>;
  answer(callId: string): Promise<void>;
  decline(callId: string): Promise<void>;
  ignore(callId: string): Promise<void>;
  hangup(callId: string): Promise<void>;
  hold(callId: string): Promise<void>;
  resume(callId: string): Promise<void>;
  mute(callId: string, muted: boolean): void;
  dtmf(callId: string, tones: string): Promise<void>;
  blindTransfer(callId: string, target: string): Promise<void>;
  beginAttendedTransfer(callId: string, target: string): Promise<void>;
  completeAttendedTransfer(callId: string): Promise<void>;
  cancelAttendedTransfer(callId: string): Promise<void>;
  addConferenceParty(callId: string, number: string): Promise<void>;
  dropConferenceParty(callId: string): Promise<void>;
  selectAccount(accountId: string): Promise<void>;
}

/** SIP session ids are Call-ID plus a From tag. Account ids are UUIDs. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:@%!*+'`~-]{0,255}$/;
const TONES = /^[0-9*#A-Da-d]{1,32}$/;
const LINE_STATES = new Set(["unregistered", "registering", "registered", "auth-failed"]);
const PHASES = new Set(["idle", "ringing", "connecting", "connected", "held"]);
const DIRECTIONS = new Set(["incoming", "outgoing"]);

export function parseCallControlRequest(
  method: string,
  path: string,
  body?: unknown,
): CallControlCommand | CallControlResponse {
  const route = path.split("?")[0]?.replace(/\/+$/, "") || "/";
  const verb = method.toUpperCase();
  if (verb === "POST" && route === "/v1/calls") return parseDial(body);
  const call = /^\/v1\/calls\/([^/]+)\/([^/]+)$/.exec(route);
  if (verb === "POST" && call) {
    const callId = decodeURIComponent(call[1] ?? "");
    if (!ID.test(callId)) return reject(400, "call id is invalid.");
    return parseCallAction(callId, call[2] ?? "", body);
  }
  const account = /^\/v1\/accounts\/([^/]+)\/select$/.exec(route);
  if (verb === "POST" && account) {
    const accountId = decodeURIComponent(account[1] ?? "");
    if (!ID.test(accountId)) return reject(400, "account id is invalid.");
    if (body !== undefined) return reject(400, "select account takes no body.");
    return { type: "selectAccount", accountId };
  }
  if (route === "/v1/phone" || route === "/v1/events") return reject(405, "Use GET for that route.");
  return reject(404, "No call-control route at that path.");
}

export function authorizeCallControl(input: {
  authorization: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  token: string;
}): CallControlResponse | null {
  if (!input.token) return reject(401, "Call control has no token.");
  if (input.origin) return reject(403, "Browser pages cannot control the phone.");
  if (!isLoopbackHost(input.host)) return reject(403, "Call control accepts only loopback hosts.");
  const presented = bearer(input.authorization);
  if (!presented || !fixedEqual(presented, input.token)) return reject(401, "Bearer token was rejected.");
  return null;
}

export function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const value = host.trim().toLowerCase();
  const name = value.startsWith("[") ? value.slice(0, value.indexOf("]") + 1) : (value.split(":")[0] ?? "");
  return name === "127.0.0.1" || name === "localhost" || name === "[::1]";
}

export async function executeCallControl(
  phone: ControlledPhone,
  command: CallControlCommand,
): Promise<CallControlResponse> {
  if (!phone.ready) return reject(503, "The phone is not ready.");
  try {
    switch (command.type) {
      case "dial": {
        if (command.accountId && !phone.accountIds.has(command.accountId)) {
          return reject(404, "No account with that id.");
        }
        const callId = await phone.dial(command.number, command.accountId);
        return { status: 201, body: { callId } };
      }
      case "selectAccount":
        if (!phone.accountIds.has(command.accountId)) return reject(404, "No account with that id.");
        await phone.selectAccount(command.accountId);
        return ok();
      case "answer":
        return await callAction(phone, command.callId, () => phone.answer(command.callId));
      case "decline":
        return await callAction(phone, command.callId, () => phone.decline(command.callId));
      case "ignore":
        return await callAction(phone, command.callId, () => phone.ignore(command.callId));
      case "hangup":
        return await callAction(phone, command.callId, () => phone.hangup(command.callId));
      case "hold":
        return await callAction(phone, command.callId, () => phone.hold(command.callId));
      case "resume":
        return await callAction(phone, command.callId, () => phone.resume(command.callId));
      case "mute":
        return await callAction(phone, command.callId, () => phone.mute(command.callId, command.muted));
      case "dtmf":
        return await callAction(phone, command.callId, () => phone.dtmf(command.callId, command.tones));
      case "blindTransfer":
        return await callAction(phone, command.callId, () => phone.blindTransfer(command.callId, command.target));
      case "beginAttendedTransfer":
        return await callAction(phone, command.callId, () =>
          phone.beginAttendedTransfer(command.callId, command.target),
        );
      case "completeAttendedTransfer":
        return await callAction(phone, command.callId, () => phone.completeAttendedTransfer(command.callId));
      case "cancelAttendedTransfer":
        return await callAction(phone, command.callId, () => phone.cancelAttendedTransfer(command.callId));
      case "addConferenceParty":
        return await callAction(phone, command.callId, () => phone.addConferenceParty(command.callId, command.number));
      case "dropConferenceParty":
        return await callAction(phone, command.callId, () => phone.dropConferenceParty(command.callId));
      default:
        return reject(404, "That call-control command is not supported.");
    }
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "The phone could not complete that request.";
    return reject(400, message);
  }
}

/** Drop a renderer payload that is not a phone snapshot. */
export function parseCallControlState(input: unknown): CallControlState | null {
  if (!isRecord(input)) return null;
  if (typeof input.ready !== "boolean") return null;
  if (input.activeAccountId !== null && typeof input.activeAccountId !== "string") return null;
  if (!Array.isArray(input.accounts) || !Array.isArray(input.calls)) return null;
  if (input.accounts.length > 32 || input.calls.length > 32) return null;
  const accounts: CallControlAccount[] = [];
  for (const item of input.accounts) {
    const account = parseAccount(item);
    if (!account) return null;
    accounts.push(account);
  }
  const calls: CallControlCall[] = [];
  for (const item of input.calls) {
    const call = parseCall(item);
    if (!call) return null;
    calls.push(call);
  }
  return {
    ready: input.ready,
    activeAccountId: typeof input.activeAccountId === "string" ? input.activeAccountId : null,
    accounts,
    calls,
  };
}

function parseDial(body: unknown): CallControlCommand | CallControlResponse {
  const record = bodyRecord(body);
  if (!record || unknownKeys(record, ["number", "accountId"])) {
    return reject(400, "Dial with number and an optional accountId.");
  }
  const number = text(record.number, 128);
  if (!number) return reject(400, "number is required.");
  const accountId = record.accountId === undefined ? undefined : text(record.accountId, 128);
  if (record.accountId !== undefined && !accountId) return reject(400, "accountId is invalid.");
  if (accountId && !ID.test(accountId)) return reject(400, "accountId is invalid.");
  return { type: "dial", number, ...(accountId ? { accountId } : {}) };
}

function parseCallAction(callId: string, action: string, body: unknown): CallControlCommand | CallControlResponse {
  if (action === "answer" || action === "decline" || action === "ignore" || action === "hangup" || action === "hold" || action === "resume") {
    if (body !== undefined) return reject(400, `${action} takes no body.`);
    return { type: action, callId };
  }
  if (action === "mute") {
    const record = bodyRecord(body);
    if (!record || unknownKeys(record, ["muted"]) || typeof record.muted !== "boolean") {
      return reject(400, "Mute with { muted: true } or { muted: false }.");
    }
    return { type: "mute", callId, muted: record.muted };
  }
  if (action === "dtmf") {
    const record = bodyRecord(body);
    if (!record || unknownKeys(record, ["tones"])) return reject(400, "DTMF needs tones.");
    const tones = text(record.tones, 32);
    if (!tones || !TONES.test(tones)) return reject(400, "tones must be 0-9, *, #, or A-D.");
    return { type: "dtmf", callId, tones };
  }
  if (action === "transfer") return parseTransfer(callId, body);
  if (action === "conference") return parseConference(callId, body);
  return reject(404, "No call-control route at that path.");
}

function parseConference(callId: string, body: unknown): CallControlCommand | CallControlResponse {
  const record = bodyRecord(body);
  if (!record || unknownKeys(record, ["number", "drop"])) {
    return reject(400, "Conference needs a number or drop.");
  }
  const drop = record.drop === true;
  const number = record.number === undefined ? undefined : text(record.number, 128);
  if (record.number !== undefined && !number) return reject(400, "number is invalid.");
  if (drop === Boolean(number)) return reject(400, "Conference needs a number or drop.");
  if (drop) return { type: "dropConferenceParty", callId };
  if (number) return { type: "addConferenceParty", callId, number };
  return reject(400, "Conference needs a number or drop.");
}

function parseTransfer(callId: string, body: unknown): CallControlCommand | CallControlResponse {
  const record = bodyRecord(body);
  if (!record || unknownKeys(record, ["target", "attended", "complete", "cancel"])) {
    return reject(400, "Transfer needs a target, or complete, or cancel.");
  }
  const complete = record.complete === true;
  const cancel = record.cancel === true;
  const attended = record.attended === true;
  const target = record.target === undefined ? undefined : text(record.target, 128);
  if (record.target !== undefined && !target) return reject(400, "target is invalid.");
  const modes = [Boolean(target) && !attended, Boolean(target) && attended, complete, cancel].filter(Boolean);
  if (modes.length !== 1) return reject(400, "Choose one of blind target, attended target, complete, or cancel.");
  if (complete) return { type: "completeAttendedTransfer", callId };
  if (cancel) return { type: "cancelAttendedTransfer", callId };
  if (attended && target) return { type: "beginAttendedTransfer", callId, target };
  if (target) return { type: "blindTransfer", callId, target };
  return reject(400, "Transfer needs a target, or complete, or cancel.");
}

async function callAction(
  phone: ControlledPhone,
  callId: string,
  run: () => Promise<void> | void,
): Promise<CallControlResponse> {
  if (!phone.callIds.has(callId)) return reject(404, "No call with that id.");
  await run();
  return ok();
}

function ok(): CallControlResponse {
  return { status: 200, body: { ok: true } };
}

function reject(status: number, error: string): CallControlResponse {
  return { status, body: { error } };
}

function bodyRecord(body: unknown): Record<string, unknown> | null {
  return isRecord(body) ? body : null;
}

function unknownKeys(record: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(record).some((key) => !allowed.includes(key));
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  return trimmed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bearer(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return match?.[1];
}

function fixedEqual(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}

function parseAccount(input: unknown): CallControlAccount | null {
  if (!isRecord(input) || typeof input.id !== "string" || !ID.test(input.id)) return null;
  if (typeof input.displayName !== "string" || typeof input.username !== "string" || typeof input.domain !== "string") {
    return null;
  }
  if (typeof input.enabled !== "boolean") return null;
  const line = input.line === null ? null : parseLine(input.line);
  if (input.line !== null && !line) return null;
  return {
    id: input.id,
    displayName: clip(input.displayName, 120),
    username: clip(input.username, 120),
    domain: clip(input.domain, 253),
    enabled: input.enabled,
    line,
  };
}

function parseLine(input: unknown): CallControlLine | null {
  if (!isRecord(input) || typeof input.state !== "string" || !LINE_STATES.has(input.state)) return null;
  if (typeof input.detail !== "string") return null;
  return { state: input.state as CallControlLine["state"], detail: clip(input.detail, 160) };
}

function parseCall(input: unknown): CallControlCall | null {
  if (!isRecord(input) || typeof input.id !== "string" || !ID.test(input.id)) return null;
  if (typeof input.accountId !== "string" || !ID.test(input.accountId)) return null;
  if (typeof input.direction !== "string" || !DIRECTIONS.has(input.direction)) return null;
  if (typeof input.phase !== "string" || !PHASES.has(input.phase)) return null;
  if (typeof input.remoteNumber !== "string" || typeof input.remoteName !== "string") return null;
  if (typeof input.startedAt !== "number" || !Number.isFinite(input.startedAt)) return null;
  if (typeof input.muted !== "boolean" || typeof input.held !== "boolean") return null;
  if (typeof input.earlyMedia !== "boolean" || typeof input.ignored !== "boolean") return null;
  if (typeof input.accountLabel !== "string") return null;
  const call: CallControlCall = {
    id: input.id,
    accountId: input.accountId,
    accountLabel: clip(input.accountLabel, 160),
    direction: input.direction as CallControlCall["direction"],
    phase: input.phase as CallControlCall["phase"],
    remoteNumber: clip(input.remoteNumber, 128),
    remoteName: clip(input.remoteName, 160),
    startedAt: input.startedAt,
    muted: input.muted,
    held: input.held,
    earlyMedia: input.earlyMedia,
    ignored: input.ignored,
  };
  if (typeof input.answeredAt === "number" && Number.isFinite(input.answeredAt)) call.answeredAt = input.answeredAt;
  if (typeof input.parentCallId === "string" && ID.test(input.parentCallId)) call.parentCallId = input.parentCallId;
  if (typeof input.consultCallId === "string" && ID.test(input.consultCallId)) call.consultCallId = input.consultCallId;
  if (input.conference !== undefined) {
    const conference = parseConferenceState(input.conference);
    if (!conference) return null;
    call.conference = conference;
  }
  return call;
}

const CONFERENCE_PHASES = new Set(["idle", "dialing", "joined", "dropped"]);
const CONFERENCE_ROLES = new Set(["self", "original", "third"]);
const CONFERENCE_STATUSES = new Set(["connected", "dialing", "dropped"]);

function parseConferenceState(input: unknown): ConferenceState | null {
  if (!isRecord(input) || typeof input.phase !== "string" || !CONFERENCE_PHASES.has(input.phase)) return null;
  if (!Array.isArray(input.parties) || input.parties.length < 2 || input.parties.length > 4) return null;
  const parties: ConferenceState["parties"] = [];
  for (const item of input.parties) {
    if (!isRecord(item) || typeof item.role !== "string" || !CONFERENCE_ROLES.has(item.role)) return null;
    if (typeof item.status !== "string" || !CONFERENCE_STATUSES.has(item.status)) return null;
    if (typeof item.number !== "string" || typeof item.name !== "string") return null;
    parties.push({
      role: item.role as ConferenceRole,
      status: item.status as ConferencePartyStatus,
      number: clip(item.number, 128),
      name: clip(item.name, 160),
    });
  }
  const state: ConferenceState = { phase: input.phase as ConferenceState["phase"], parties };
  if (input.thirdCallId !== undefined) {
    if (typeof input.thirdCallId !== "string" || !ID.test(input.thirdCallId)) return null;
    state.thirdCallId = input.thirdCallId;
  }
  return state;
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}
