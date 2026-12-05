/**
 * Call-record hints and payloads for the call records API.
 * Pure data: no network, no credentials, no logging.
 */

export const CALL_RECORD_DIRECTIONS = ["inbound", "outbound"] as const;
export type CallRecordDirection = (typeof CALL_RECORD_DIRECTIONS)[number];

export const CALL_RECORD_DISPOSITIONS = ["ringing", "answered", "missed", "transferred", "failed"] as const;
export type CallRecordDisposition = (typeof CALL_RECORD_DISPOSITIONS)[number];

export interface CallRecordParty {
  number: string;
  displayName?: string;
}

export interface CallRecordRule {
  id?: string;
  name?: string;
}

/** Body of POST /calls. `durationSeconds` is left for the API to set. */
export interface CreateCallBody {
  callId: string;
  extension: string;
  account?: string;
  direction: CallRecordDirection;
  remoteParty: CallRecordParty;
  queueName?: string;
  outboundRule?: CallRecordRule;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  disposition: CallRecordDisposition;
  sipCallId?: string;
  metadata?: Record<string, string>;
}

/** Body of PATCH /calls/{callId}. Omitted fields stay as they are. No `callId`. */
export interface PatchCallBody {
  extension?: string;
  account?: string;
  direction?: CallRecordDirection;
  remoteParty?: { number?: string; displayName?: string };
  queueName?: string;
  outboundRule?: CallRecordRule;
  startedAt?: string;
  answeredAt?: string;
  endedAt?: string;
  disposition?: CallRecordDisposition;
  sipCallId?: string;
  metadata?: Record<string, string>;
}

export type HeaderValue = string | readonly string[];
export type HeaderBag = Record<string, HeaderValue | undefined>;

export interface InviteHints {
  queueName?: string;
  outboundRule?: CallRecordRule;
  metadata?: Record<string, string>;
}

export interface CallRecordDraft {
  localId: string;
  callId: string;
  extension: string;
  accountId?: string;
  direction: CallRecordDirection;
  remoteNumber: string;
  remoteDisplayName?: string;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  disposition: CallRecordDisposition;
  sipCallId?: string;
  hints: InviteHints;
}

export interface CallEndFacts {
  endedAt: string;
  answered: boolean;
  transferred: boolean;
  failed: boolean;
}

export interface CallRecordSink {
  create(body: CreateCallBody): Promise<boolean>;
  patch(callId: string, body: PatchCallBody): Promise<boolean>;
}

const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;
const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const METADATA_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const QUEUE_HEADERS = [
  "x-queue-name",
  "x-asterisk-queue-name",
  "x-asterisk-queue",
  "x-freepbx-queue-name",
  "x-freepbx-queue",
  "x-pbx-queue-name",
  "x-pbx-queue",
  "x-queue",
  "queue-name",
  "queue",
] as const;

const HONORED = new Set<string>([
  ...QUEUE_HEADERS,
  "x-outbound-rule",
  "x-outbound-rule-id",
  "diversion",
  "history-info",
]);

const CANONICAL: Record<string, string> = {
  "x-queue-name": "X-Queue-Name",
  "x-asterisk-queue-name": "X-Asterisk-Queue-Name",
  "x-asterisk-queue": "X-Asterisk-Queue",
  "x-freepbx-queue-name": "X-FreePBX-Queue-Name",
  "x-freepbx-queue": "X-FreePBX-Queue",
  "x-pbx-queue-name": "X-PBX-Queue-Name",
  "x-pbx-queue": "X-PBX-Queue",
  "x-queue": "X-Queue",
  "queue-name": "Queue-Name",
  queue: "Queue",
  "x-outbound-rule": "X-Outbound-Rule",
  "x-outbound-rule-id": "X-Outbound-Rule-Id",
  diversion: "Diversion",
  "history-info": "History-Info",
};

/**
 * Hold is still an answered call. A transfer wins over answer.
 * An unanswered SIP error or timeout is `failed`; any other unanswered end is `missed`.
 */
export function dispositionForCall(input: {
  answered: boolean;
  held: boolean;
  transferred: boolean;
  failed: boolean;
  ended: boolean;
}): CallRecordDisposition {
  if (input.transferred) return "transferred";
  if (input.answered || input.held) return "answered";
  if (input.failed) return "failed";
  if (input.ended) return "missed";
  return "ringing";
}

export function parseInviteHints(headers: HeaderBag, options?: { localExtension?: string }): InviteHints {
  const queue = queueFromHeaders(headers, options?.localExtension);
  const ruleName = cleanText(unquote(firstValue(headers, "x-outbound-rule") ?? ""), 128);
  const ruleId = cleanText(unquote(firstValue(headers, "x-outbound-rule-id") ?? ""), 128);
  const outboundRule: CallRecordRule = {};
  if (ruleId) outboundRule.id = ruleId;
  if (ruleName) outboundRule.name = ruleName;

  const metadata: Record<string, string> = {};
  const used = new Set<string>();
  const add = (name: string, values: string[]) => {
    if (values.length === 0 || Object.keys(metadata).length >= 32) return;
    const key = canonicalHeaderName(name);
    const slot = key.toLowerCase();
    if (!METADATA_KEY.test(key) || used.has(slot)) return;
    const raw = metadataValue(values.join(", "));
    if (!raw) return;
    metadata[key] = raw;
    used.add(slot);
  };

  for (const name of [...QUEUE_HEADERS, "x-outbound-rule", "x-outbound-rule-id", "diversion", "history-info"]) {
    add(name, valuesOf(headers, name));
  }
  const extras = Object.keys(headers)
    .filter((name) => isPbxHeader(name) && !HONORED.has(name.toLowerCase()))
    .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()));
  for (const name of extras) add(name, valuesOf(headers, name));

  const hints: InviteHints = {};
  if (queue) hints.queueName = queue;
  if (outboundRule.id || outboundRule.name) hints.outboundRule = outboundRule;
  if (Object.keys(metadata).length > 0) hints.metadata = metadata;
  return hints;
}

export function mergeHints(base: InviteHints, extra: InviteHints): InviteHints {
  const metadata = { ...(extra.metadata ?? {}), ...(base.metadata ?? {}) };
  const id = base.outboundRule?.id ?? extra.outboundRule?.id;
  const name = base.outboundRule?.name ?? extra.outboundRule?.name;
  const hints: InviteHints = {};
  const queueName = base.queueName ?? extra.queueName;
  if (queueName) hints.queueName = queueName;
  if (id || name) hints.outboundRule = { ...(id ? { id } : {}), ...(name ? { name } : {}) };
  if (Object.keys(metadata).length > 0) hints.metadata = metadata;
  return hints;
}

export function buildCreateBody(draft: CallRecordDraft): CreateCallBody | null {
  const extension = cleanIdentifier(draft.extension, 128);
  const number = cleanText(draft.remoteNumber, 64);
  if (!extension || !number || !CALL_ID.test(draft.callId) || !isTimestamp(draft.startedAt)) return null;
  if (draft.direction !== "inbound" && draft.direction !== "outbound") return null;
  if (!CALL_RECORD_DISPOSITIONS.includes(draft.disposition)) return null;

  const remoteParty: CallRecordParty = { number };
  const displayName = draft.remoteDisplayName ? cleanText(draft.remoteDisplayName, 128) : undefined;
  if (displayName) remoteParty.displayName = displayName;

  const body: CreateCallBody = {
    callId: draft.callId,
    extension,
    direction: draft.direction,
    remoteParty,
    startedAt: draft.startedAt,
    disposition: draft.disposition,
  };
  const account = draft.accountId ? cleanIdentifier(draft.accountId, 128) : undefined;
  if (account && account !== extension) body.account = account;
  if (draft.hints.queueName) body.queueName = draft.hints.queueName;
  if (draft.hints.outboundRule) body.outboundRule = { ...draft.hints.outboundRule };
  if (draft.answeredAt && isTimestamp(draft.answeredAt)) body.answeredAt = draft.answeredAt;
  if (draft.endedAt && isTimestamp(draft.endedAt)) body.endedAt = draft.endedAt;
  const sipCallId = draft.sipCallId ? cleanText(draft.sipCallId, 255) : undefined;
  if (sipCallId) body.sipCallId = sipCallId;
  if (draft.hints.metadata && Object.keys(draft.hints.metadata).length > 0) {
    body.metadata = { ...draft.hints.metadata };
  }
  return body;
}

/** Fields that differ. `durationSeconds` is never sent; the API derives it. */
export function buildPatchBody(previous: CreateCallBody, next: CreateCallBody): PatchCallBody | null {
  const patch: PatchCallBody = {};
  if (next.disposition !== previous.disposition) patch.disposition = next.disposition;
  if (next.answeredAt && next.answeredAt !== previous.answeredAt) patch.answeredAt = next.answeredAt;
  if (next.endedAt && next.endedAt !== previous.endedAt) patch.endedAt = next.endedAt;
  if (next.queueName && next.queueName !== previous.queueName) patch.queueName = next.queueName;
  if (next.sipCallId && next.sipCallId !== previous.sipCallId) patch.sipCallId = next.sipCallId;
  if (next.account && next.account !== previous.account) patch.account = next.account;
  if (next.extension !== previous.extension) patch.extension = next.extension;
  if (next.direction !== previous.direction) patch.direction = next.direction;
  if (next.startedAt !== previous.startedAt) patch.startedAt = next.startedAt;
  if (next.outboundRule && !sameRule(previous.outboundRule, next.outboundRule)) {
    patch.outboundRule = { ...next.outboundRule };
  }
  if (next.metadata && !sameRecord(previous.metadata, next.metadata)) patch.metadata = { ...next.metadata };
  if (!sameParty(previous.remoteParty, next.remoteParty)) {
    const remote: { number?: string; displayName?: string } = {};
    if (next.remoteParty.number !== previous.remoteParty.number) remote.number = next.remoteParty.number;
    if (next.remoteParty.displayName && next.remoteParty.displayName !== previous.remoteParty.displayName) {
      remote.displayName = next.remoteParty.displayName;
    }
    if (remote.number || remote.displayName) patch.remoteParty = remote;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

export class CallRecordReporter {
  private readonly drafts = new Map<string, CallRecordDraft>();
  private readonly sent = new Map<string, CreateCallBody>();
  private readonly skipped = new Set<string>();
  private readonly chains = new Map<string, Promise<void>>();

  constructor(private readonly sink: CallRecordSink) {}

  start(draft: CallRecordDraft): void {
    if (this.drafts.has(draft.localId)) return;
    const stored = cloneDraft({ ...draft, disposition: "ringing" });
    const body = buildCreateBody(stored);
    if (!body) return;
    this.drafts.set(draft.localId, stored);
    this.enqueue(draft.localId, async () => {
      const ok = await this.sink.create(body).catch(() => false);
      if (!ok) {
        this.skipped.add(draft.localId);
        return;
      }
      this.sent.set(draft.localId, body);
    });
  }

  markAnswered(localId: string, answeredAt: string): void {
    const draft = this.drafts.get(localId);
    if (!draft || draft.endedAt || draft.disposition === "transferred" || draft.disposition === "answered") return;
    draft.answeredAt = answeredAt;
    draft.disposition = "answered";
    this.publish(localId);
  }

  markTransferred(localId: string): void {
    const draft = this.drafts.get(localId);
    if (!draft || draft.disposition === "transferred") return;
    draft.disposition = "transferred";
    this.publish(localId);
  }

  noteHints(localId: string, hints: InviteHints): void {
    const draft = this.drafts.get(localId);
    if (!draft) return;
    const merged = mergeHints(draft.hints, hints);
    if (JSON.stringify(merged) === JSON.stringify(draft.hints)) return;
    draft.hints = merged;
    this.publish(localId);
  }

  markEnded(localId: string, facts: CallEndFacts): void {
    const draft = this.drafts.get(localId);
    if (!draft || draft.endedAt) return;
    draft.endedAt = facts.endedAt;
    draft.disposition = dispositionForCall({
      answered: facts.answered,
      held: false,
      transferred: facts.transferred || draft.disposition === "transferred",
      failed: facts.failed,
      ended: true,
    });
    this.publish(localId);
  }

  idle(): Promise<void> {
    return Promise.all([...this.chains.values()]).then(() => undefined);
  }

  private publish(localId: string): void {
    this.enqueue(localId, async () => {
      if (this.skipped.has(localId)) return;
      const draft = this.drafts.get(localId);
      const previous = this.sent.get(localId);
      if (!draft || !previous) return;
      const next = buildCreateBody(draft);
      if (!next) return;
      const patch = buildPatchBody(previous, next);
      if (!patch) {
        this.sent.set(localId, next);
        return;
      }
      const ok = await this.sink.patch(previous.callId, patch).catch(() => false);
      if (ok) this.sent.set(localId, next);
    });
  }

  private enqueue(localId: string, task: () => Promise<void>): void {
    const previous = this.chains.get(localId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.chains.set(localId, next);
  }
}

function queueFromHeaders(headers: HeaderBag, localExtension: string | undefined): string | undefined {
  for (const name of QUEUE_HEADERS) {
    const value = firstValue(headers, name);
    if (!value) continue;
    const token = queueToken(value);
    if (token) return token;
  }
  const diversion = valuesOf(headers, "diversion").join(", ");
  const diverted = firstDiversionUser(diversion);
  if (diverted && !sameExtension(diverted, localExtension)) return cleanText(diverted, 128);
  const history = valuesOf(headers, "history-info").join(", ");
  const redirecting = historyRedirectingUser(history);
  if (redirecting && !sameExtension(redirecting, localExtension)) return cleanText(redirecting, 128);
  return undefined;
}

function queueToken(value: string): string | undefined {
  const trimmed = value.trim();
  if (/(?:sip|sips|tel):/i.test(trimmed)) {
    const user = uriUser(trimmed);
    if (user) return cleanText(user, 128);
  }
  return cleanText(unquote(trimmed), 128);
}

function firstDiversionUser(value: string): string | undefined {
  if (!value) return undefined;
  const first = splitHeaderList(value)[0];
  return first ? uriUser(first) : undefined;
}

function historyRedirectingUser(value: string): string | undefined {
  if (!value) return undefined;
  const entries = splitHeaderList(value);
  if (entries.length < 2) return undefined;
  const causeIndex = entries.findIndex((entry) => /[;?]cause=/i.test(entry));
  const redirecting = causeIndex > 0 ? entries[causeIndex - 1] : entries[entries.length - 2];
  return redirecting ? uriUser(redirecting) : undefined;
}

function uriUser(entry: string): string | undefined {
  const angle = entry.match(/<([^>]+)>/);
  const candidate = angle?.[1] ?? entry.match(/(?:sip|sips|tel):[^\s,>]+/i)?.[0];
  if (!candidate) return undefined;
  const colon = candidate.indexOf(":");
  if (colon < 0) return undefined;
  const rest = candidate.slice(colon + 1);
  const beforeParam = rest.split(";")[0] ?? "";
  const at = beforeParam.indexOf("@");
  const user = (at >= 0 ? beforeParam.slice(0, at) : beforeParam).trim();
  if (!user) return undefined;
  try {
    return decodeURIComponent(user);
  } catch {
    return user;
  }
}

function splitHeaderList(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let angles = 0;
  let quotes = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (char === '"' && value[index - 1] !== "\\") quotes = !quotes;
    else if (!quotes && char === "<") angles += 1;
    else if (!quotes && char === ">" && angles > 0) angles -= 1;
    if (!quotes && angles === 0 && char === ",") {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function isPbxHeader(name: string): boolean {
  const lower = name.toLowerCase();
  if (HONORED.has(lower)) return true;
  return /^(x-asterisk-|x-freepbx-|x-pbx-|x-queue|x-outbound-|x-original-|x-cid-|x-callerid-|x-caller-)/.test(lower);
}

function canonicalHeaderName(name: string): string {
  const lower = name.toLowerCase();
  const known = CANONICAL[lower];
  if (known) return known;
  if (METADATA_KEY.test(name) && name !== lower) return name;
  return lower
    .split("-")
    .map((part) => (part ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join("-");
}

function valuesOf(headers: HeaderBag, name: string): string[] {
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== lower || value === undefined) continue;
    const list = typeof value === "string" ? [value] : [...value];
    return list.map((item) => item.trim()).filter((item) => item.length > 0);
  }
  return [];
}

function firstValue(headers: HeaderBag, name: string): string | undefined {
  return valuesOf(headers, name)[0];
}

function metadataValue(value: string): string | undefined {
  const cleaned = stripControls(value, " ").replace(/ {2,}/g, " ").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, 1024);
}

function cleanText(value: string, max: number): string | undefined {
  const cleaned = stripControls(value, "").trim();
  if (!cleaned) return undefined;
  return cleaned.slice(0, max);
}

function stripControls(value: string, replacement: string): string {
  let next = "";
  for (const char of value) {
    const code = char.charCodeAt(0);
    next += code <= 0x1f || code === 0x7f ? replacement : char;
  }
  return next;
}

function cleanIdentifier(value: string, max: number): string | undefined {
  const cleaned = cleanText(value, max);
  if (!cleaned || /[\s/]/.test(cleaned)) return undefined;
  return cleaned;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1);
  return trimmed;
}

function isTimestamp(value: string): boolean {
  return TIMESTAMP.test(value) && !Number.isNaN(Date.parse(value));
}

function sameExtension(user: string, extension: string | undefined): boolean {
  return Boolean(extension) && user.toLowerCase() === extension?.toLowerCase();
}

function sameRule(left: CallRecordRule | undefined, right: CallRecordRule | undefined): boolean {
  return (left?.id ?? "") === (right?.id ?? "") && (left?.name ?? "") === (right?.name ?? "");
}

function sameRecord(left: Record<string, string> | undefined, right: Record<string, string> | undefined): boolean {
  const leftKeys = Object.keys(left ?? {}).sort();
  const rightKeys = Object.keys(right ?? {}).sort();
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key, index) => key === rightKeys[index] && left?.[key] === right?.[key]);
}

function sameParty(left: CallRecordParty, right: CallRecordParty): boolean {
  return left.number === right.number && (left.displayName ?? "") === (right.displayName ?? "");
}

function cloneDraft(draft: CallRecordDraft): CallRecordDraft {
  return {
    ...draft,
    hints: {
      ...draft.hints,
      outboundRule: draft.hints.outboundRule ? { ...draft.hints.outboundRule } : undefined,
      metadata: draft.hints.metadata ? { ...draft.hints.metadata } : undefined,
    },
  };
}
