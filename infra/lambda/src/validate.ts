import { randomUUID } from "node:crypto";

import {
  DIRECTIONS,
  DISPOSITIONS,
  isPlainObject,
  type CallRecord,
  type Direction,
  type Disposition,
  type ListQuery,
  type OutboundRule,
  type PageKey,
  type RemoteParty,
} from "./types.ts";

export class HttpError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;
const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const METADATA_KEY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const CONTROL = /[\u0000-\u001F\u007F]/;
const DURATION_MAX = 864000;
const BODY_MAX = 32768;

/** Optional integer seconds. Omitted means unknown; the API does not invent them. */
export const MEASURED_SECONDS = [
  "holdSeconds",
  "muteSeconds",
  "ringSeconds",
  "talkSeconds",
  "queueWaitSeconds",
  "earlyMediaSeconds",
] as const;

const CREATE_FIELDS = [
  "callId",
  "extension",
  "account",
  "direction",
  "remoteParty",
  "queueName",
  "queueExtension",
  "outboundRule",
  "startedAt",
  "answeredAt",
  "endedAt",
  "durationSeconds",
  ...MEASURED_SECONDS,
  "disposition",
  "sipCallId",
  "metadata",
] as const;

const PATCH_FIELDS = [
  "extension",
  "account",
  "direction",
  "remoteParty",
  "queueName",
  "queueExtension",
  "outboundRule",
  "startedAt",
  "answeredAt",
  "endedAt",
  "durationSeconds",
  ...MEASURED_SECONDS,
  "disposition",
  "sipCallId",
  "metadata",
] as const;

export interface CallPatch {
  extension?: string;
  account?: string | null;
  direction?: Direction;
  remoteParty?: { number?: string; displayName?: string | null };
  queueName?: string | null;
  queueExtension?: string | null;
  outboundRule?: { id?: string | null; name?: string | null } | null;
  startedAt?: string;
  answeredAt?: string | null;
  endedAt?: string | null;
  durationSeconds?: number | null;
  holdSeconds?: number | null;
  muteSeconds?: number | null;
  ringSeconds?: number | null;
  talkSeconds?: number | null;
  queueWaitSeconds?: number | null;
  earlyMediaSeconds?: number | null;
  disposition?: Disposition;
  sipCallId?: string | null;
  metadata?: Record<string, string> | null;
}

export function readJsonBody(raw: string, isBase64Encoded: boolean): unknown {
  const text = isBase64Encoded ? Buffer.from(raw, "base64").toString("utf8") : raw;
  if (text.length > BODY_MAX) {
    throw new HttpError(400, "VALIDATION_ERROR", "Request body is too large");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "Request body must be JSON");
  }
}

export function assertCallId(value: string): string {
  const trimmed = value.trim();
  if (!CALL_ID.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "callId is invalid");
  }
  return trimmed;
}

export function parseCreate(body: unknown, now: Date): CallRecord {
  const obj = bodyObject(body);
  rejectServerManaged(obj);
  assertAllowed(obj, CREATE_FIELDS, "");

  const callId = Object.hasOwn(obj, "callId")
    ? requireCallIdValue(obj.callId)
    : randomUUID();
  const extension = requirePresentIdentifier(obj, "extension", 128);
  const direction = requireEnum(
    required(obj, "direction", "direction is required"),
    "direction",
    DIRECTIONS,
  );
  const remoteParty = requireRemoteParty(required(obj, "remoteParty", "remoteParty is required"));
  const startedAt = Object.hasOwn(obj, "startedAt")
    ? normalizeTimestamp(obj.startedAt, "startedAt")
    : now.toISOString();
  const disposition = Object.hasOwn(obj, "disposition")
    ? requireEnum(obj.disposition, "disposition", DISPOSITIONS)
    : "ringing";

  const record: CallRecord = {
    callId,
    extension,
    direction,
    remoteParty,
    startedAt,
    disposition,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    version: 1,
  };

  if (Object.hasOwn(obj, "account")) record.account = requireIdentifier(obj.account, "account", 128);
  if (Object.hasOwn(obj, "queueName")) record.queueName = requireText(obj.queueName, "queueName", 128);
  if (Object.hasOwn(obj, "queueExtension")) {
    record.queueExtension = requireText(obj.queueExtension, "queueExtension", 128);
  }
  if (Object.hasOwn(obj, "outboundRule")) record.outboundRule = requireOutboundRule(obj.outboundRule);
  if (Object.hasOwn(obj, "answeredAt")) record.answeredAt = normalizeTimestamp(obj.answeredAt, "answeredAt");
  if (Object.hasOwn(obj, "endedAt")) record.endedAt = normalizeTimestamp(obj.endedAt, "endedAt");
  if (Object.hasOwn(obj, "durationSeconds")) {
    record.durationSeconds = requireDuration(obj.durationSeconds, "durationSeconds");
  }
  readMeasured(obj, record);
  if (Object.hasOwn(obj, "sipCallId")) record.sipCallId = requireSipCallId(obj.sipCallId);
  if (Object.hasOwn(obj, "metadata")) record.metadata = requireMetadata(obj.metadata);

  assertTimeline(record);
  if (record.endedAt && record.durationSeconds === undefined) {
    record.durationSeconds = durationFromTimestamps(record.startedAt, record.answeredAt, record.endedAt);
  }
  return toStoredRecord(record);
}

export function parsePatch(body: unknown): CallPatch {
  const obj = bodyObject(body);
  rejectServerManaged(obj);
  if (Object.hasOwn(obj, "callId")) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      "callId is taken from the path and cannot be changed",
    );
  }
  assertAllowed(obj, PATCH_FIELDS, "");

  const patch: CallPatch = {};
  if (Object.hasOwn(obj, "extension")) patch.extension = requireIdentifier(obj.extension, "extension", 128);
  if (Object.hasOwn(obj, "account")) {
    patch.account = obj.account === null ? null : requireIdentifier(obj.account, "account", 128);
  }
  if (Object.hasOwn(obj, "direction")) patch.direction = requireEnum(obj.direction, "direction", DIRECTIONS);
  if (Object.hasOwn(obj, "remoteParty")) patch.remoteParty = parseRemotePartyPatch(obj.remoteParty);
  if (Object.hasOwn(obj, "queueName")) {
    patch.queueName = obj.queueName === null ? null : requireText(obj.queueName, "queueName", 128);
  }
  if (Object.hasOwn(obj, "queueExtension")) {
    patch.queueExtension =
      obj.queueExtension === null ? null : requireText(obj.queueExtension, "queueExtension", 128);
  }
  if (Object.hasOwn(obj, "outboundRule")) patch.outboundRule = parseOutboundRulePatch(obj.outboundRule);
  if (Object.hasOwn(obj, "startedAt")) patch.startedAt = normalizeTimestamp(obj.startedAt, "startedAt");
  if (Object.hasOwn(obj, "answeredAt")) {
    patch.answeredAt = obj.answeredAt === null ? null : normalizeTimestamp(obj.answeredAt, "answeredAt");
  }
  if (Object.hasOwn(obj, "endedAt")) {
    patch.endedAt = obj.endedAt === null ? null : normalizeTimestamp(obj.endedAt, "endedAt");
  }
  if (Object.hasOwn(obj, "durationSeconds")) {
    patch.durationSeconds =
      obj.durationSeconds === null ? null : requireDuration(obj.durationSeconds, "durationSeconds");
  }
  readMeasuredPatch(obj, patch);
  if (Object.hasOwn(obj, "disposition")) {
    patch.disposition = requireEnum(obj.disposition, "disposition", DISPOSITIONS);
  }
  if (Object.hasOwn(obj, "sipCallId")) {
    patch.sipCallId = obj.sipCallId === null ? null : requireSipCallId(obj.sipCallId);
  }
  if (Object.hasOwn(obj, "metadata")) {
    patch.metadata = obj.metadata === null ? null : requireMetadata(obj.metadata);
  }

  if (Object.keys(patch).length === 0) {
    throw new HttpError(400, "VALIDATION_ERROR", "PATCH body must include at least one field");
  }
  return patch;
}

export function applyPatch(existing: CallRecord, patch: CallPatch, now: Date): CallRecord {
  const next: CallRecord = {
    ...existing,
    remoteParty: { ...existing.remoteParty },
    updatedAt: now.toISOString(),
    version: existing.version + 1,
  };
  if (existing.outboundRule) next.outboundRule = { ...existing.outboundRule };
  if (existing.metadata) next.metadata = { ...existing.metadata };

  if (patch.extension !== undefined) next.extension = patch.extension;
  if (patch.account !== undefined) {
    if (patch.account === null) delete next.account;
    else next.account = patch.account;
  }
  if (patch.direction !== undefined) next.direction = patch.direction;
  if (patch.remoteParty !== undefined) {
    if (patch.remoteParty.number !== undefined) next.remoteParty.number = patch.remoteParty.number;
    if (patch.remoteParty.displayName !== undefined) {
      if (patch.remoteParty.displayName === null) delete next.remoteParty.displayName;
      else next.remoteParty.displayName = patch.remoteParty.displayName;
    }
  }
  if (patch.queueName !== undefined) {
    if (patch.queueName === null) delete next.queueName;
    else next.queueName = patch.queueName;
  }
  if (patch.queueExtension !== undefined) {
    if (patch.queueExtension === null) delete next.queueExtension;
    else next.queueExtension = patch.queueExtension;
  }
  if (patch.outboundRule !== undefined) {
    if (patch.outboundRule === null) {
      delete next.outboundRule;
    } else {
      const rule: OutboundRule = { ...(next.outboundRule ?? {}) };
      if (patch.outboundRule.id !== undefined) {
        if (patch.outboundRule.id === null) delete rule.id;
        else rule.id = patch.outboundRule.id;
      }
      if (patch.outboundRule.name !== undefined) {
        if (patch.outboundRule.name === null) delete rule.name;
        else rule.name = patch.outboundRule.name;
      }
      if (!rule.id && !rule.name) delete next.outboundRule;
      else next.outboundRule = rule;
    }
  }
  if (patch.startedAt !== undefined) next.startedAt = patch.startedAt;
  if (patch.answeredAt !== undefined) {
    if (patch.answeredAt === null) delete next.answeredAt;
    else next.answeredAt = patch.answeredAt;
  }
  if (patch.endedAt !== undefined) {
    if (patch.endedAt === null) delete next.endedAt;
    else next.endedAt = patch.endedAt;
  }
  if (patch.disposition !== undefined) next.disposition = patch.disposition;
  if (patch.sipCallId !== undefined) {
    if (patch.sipCallId === null) delete next.sipCallId;
    else next.sipCallId = patch.sipCallId;
  }
  if (patch.metadata !== undefined) {
    if (patch.metadata === null || Object.keys(patch.metadata).length === 0) delete next.metadata;
    else next.metadata = patch.metadata;
  }

  assertTimeline(next);

  const timesTouched =
    patch.startedAt !== undefined || patch.answeredAt !== undefined || patch.endedAt !== undefined;
  for (const key of MEASURED_SECONDS) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else next[key] = value;
  }
  if (patch.durationSeconds !== undefined) {
    if (patch.durationSeconds === null) delete next.durationSeconds;
    else next.durationSeconds = patch.durationSeconds;
  } else if (patch.endedAt === null) {
    delete next.durationSeconds;
  } else if (timesTouched && next.endedAt) {
    next.durationSeconds = durationFromTimestamps(next.startedAt, next.answeredAt, next.endedAt);
  }

  return toStoredRecord(next);
}

export function parseListQuery(
  input: Record<string, string | undefined> | null | undefined,
): ListQuery {
  const source = input ?? {};
  const allowed = ["extension", "from", "to", "limit", "nextToken"];
  const unknown = Object.keys(source)
    .filter((key) => !allowed.includes(key))
    .sort();
  if (unknown.length > 0) {
    throw new HttpError(400, "VALIDATION_ERROR", `Unknown query parameter: ${unknown.join(", ")}`);
  }
  if (source.extension === undefined) {
    throw new HttpError(400, "VALIDATION_ERROR", "extension is required");
  }

  const extension = requireIdentifier(source.extension, "extension", 128);
  const from = source.from === undefined ? undefined : normalizeTimestamp(source.from, "from");
  const to = source.to === undefined ? undefined : normalizeTimestamp(source.to, "to");
  if (from && to && from > to) {
    throw new HttpError(400, "VALIDATION_ERROR", "from must be before or equal to to");
  }
  const limit = parseLimit(source.limit);

  const query: ListQuery = { extension, limit };
  if (from) query.from = from;
  if (to) query.to = to;
  if (source.nextToken !== undefined) {
    const token = decodeNextToken(source.nextToken);
    if (token.extension !== extension || token.from !== (from ?? null) || token.to !== (to ?? null)) {
      throw new HttpError(400, "VALIDATION_ERROR", "nextToken does not match this query");
    }
    query.exclusiveStartKey = {
      callId: token.callId,
      extension: token.extension,
      startedAt: token.startedAt,
    };
  }
  return query;
}

export function encodeNextToken(key: PageKey, query: { from?: string; to?: string }): string {
  const payload = {
    callId: key.callId,
    extension: key.extension,
    startedAt: key.startedAt,
    from: query.from ?? null,
    to: query.to ?? null,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function toStoredRecord(record: CallRecord): CallRecord {
  const stored: CallRecord = {
    callId: record.callId,
    extension: record.extension,
    direction: record.direction,
    remoteParty: { number: record.remoteParty.number },
    startedAt: record.startedAt,
    disposition: record.disposition,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    version: record.version,
  };
  if (record.remoteParty.displayName) stored.remoteParty.displayName = record.remoteParty.displayName;
  if (record.account) stored.account = record.account;
  if (record.queueName) stored.queueName = record.queueName;
  if (record.queueExtension) stored.queueExtension = record.queueExtension;
  if (record.outboundRule?.id || record.outboundRule?.name) {
    const rule: OutboundRule = {};
    if (record.outboundRule.id) rule.id = record.outboundRule.id;
    if (record.outboundRule.name) rule.name = record.outboundRule.name;
    stored.outboundRule = rule;
  }
  if (record.answeredAt) stored.answeredAt = record.answeredAt;
  if (record.endedAt) stored.endedAt = record.endedAt;
  if (record.durationSeconds !== undefined) stored.durationSeconds = record.durationSeconds;
  for (const key of MEASURED_SECONDS) {
    if (record[key] !== undefined) stored[key] = record[key];
  }
  if (record.sipCallId) stored.sipCallId = record.sipCallId;
  if (record.metadata && Object.keys(record.metadata).length > 0) {
    stored.metadata = { ...record.metadata };
  }
  return stored;
}

function bodyObject(body: unknown): Record<string, unknown> {
  if (!isPlainObject(body)) {
    throw new HttpError(400, "VALIDATION_ERROR", "JSON body must be an object");
  }
  return body;
}

function rejectServerManaged(obj: Record<string, unknown>): void {
  for (const field of ["createdAt", "updatedAt", "version"]) {
    if (Object.hasOwn(obj, field)) {
      throw new HttpError(400, "VALIDATION_ERROR", `${field} is server-managed`);
    }
  }
}

function assertAllowed(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  const extra = Object.keys(obj)
    .filter((key) => !allowed.includes(key))
    .sort();
  if (extra.length === 0) return;
  const names = extra.map((key) => (label ? `${label}.${key}` : key));
  throw new HttpError(400, "VALIDATION_ERROR", `Unknown field: ${names.join(", ")}`);
}

function required(obj: Record<string, unknown>, key: string, message: string): unknown {
  if (!Object.hasOwn(obj, key)) throw new HttpError(400, "VALIDATION_ERROR", message);
  return obj[key];
}

function requirePresentIdentifier(obj: Record<string, unknown>, field: string, max: number): string {
  if (!Object.hasOwn(obj, field)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is required`);
  }
  return requireIdentifier(obj[field], field, max);
}

function requireCallIdValue(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", "callId must be a string");
  }
  return assertCallId(value);
}

function requireIdentifier(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max || /[\s\u0000-\u001F\u007F/]/.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is invalid`);
  }
  return trimmed;
}

function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > max || CONTROL.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is invalid`);
  }
  return trimmed;
}

function requireSipCallId(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpError(400, "VALIDATION_ERROR", "sipCallId must be a string");
  }
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 255 || CONTROL.test(trimmed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "sipCallId is invalid");
  }
  return trimmed;
}

function requireEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function requireDuration(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > DURATION_MAX) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      `${field} must be an integer from 0 to ${DURATION_MAX}`,
    );
  }
  return value;
}

export function normalizeTimestamp(value: unknown, field: string): string {
  if (typeof value !== "string" || !TIMESTAMP.test(value)) {
    throw new HttpError(
      400,
      "VALIDATION_ERROR",
      `${field} must be an ISO-8601 timestamp with a timezone`,
    );
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is not a valid timestamp`);
  }
  const year = new Date(parsed).getUTCFullYear();
  if (year < 2000 || year > 2100) {
    throw new HttpError(400, "VALIDATION_ERROR", `${field} is out of range`);
  }
  return new Date(parsed).toISOString();
}

function requireRemoteParty(value: unknown): RemoteParty {
  if (!isPlainObject(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "remoteParty must be an object");
  }
  assertAllowed(value, ["number", "displayName"], "remoteParty");
  if (!Object.hasOwn(value, "number")) {
    throw new HttpError(400, "VALIDATION_ERROR", "remoteParty.number is required");
  }
  const party: RemoteParty = { number: requireText(value.number, "remoteParty.number", 64) };
  if (Object.hasOwn(value, "displayName")) {
    party.displayName = requireText(value.displayName, "remoteParty.displayName", 128);
  }
  return party;
}

function parseRemotePartyPatch(value: unknown): { number?: string; displayName?: string | null } {
  if (value === null || !isPlainObject(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "remoteParty must be an object");
  }
  assertAllowed(value, ["number", "displayName"], "remoteParty");
  const patch: { number?: string; displayName?: string | null } = {};
  if (Object.hasOwn(value, "number")) {
    if (value.number === null) {
      throw new HttpError(400, "VALIDATION_ERROR", "remoteParty.number cannot be null");
    }
    patch.number = requireText(value.number, "remoteParty.number", 64);
  }
  if (Object.hasOwn(value, "displayName")) {
    patch.displayName =
      value.displayName === null ? null : requireText(value.displayName, "remoteParty.displayName", 128);
  }
  if (!Object.hasOwn(value, "number") && !Object.hasOwn(value, "displayName")) {
    throw new HttpError(400, "VALIDATION_ERROR", "remoteParty must include number or displayName");
  }
  return patch;
}

function requireOutboundRule(value: unknown): OutboundRule {
  if (value === null || !isPlainObject(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "outboundRule must be an object");
  }
  assertAllowed(value, ["id", "name"], "outboundRule");
  const rule: OutboundRule = {};
  if (Object.hasOwn(value, "id")) {
    if (value.id === null) {
      throw new HttpError(400, "VALIDATION_ERROR", "outboundRule.id cannot be null");
    }
    rule.id = requireText(value.id, "outboundRule.id", 128);
  }
  if (Object.hasOwn(value, "name")) {
    if (value.name === null) {
      throw new HttpError(400, "VALIDATION_ERROR", "outboundRule.name cannot be null");
    }
    rule.name = requireText(value.name, "outboundRule.name", 128);
  }
  if (!rule.id && !rule.name) {
    throw new HttpError(400, "VALIDATION_ERROR", "outboundRule requires id or name");
  }
  return rule;
}

function parseOutboundRulePatch(
  value: unknown,
): { id?: string | null; name?: string | null } | null {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "outboundRule must be an object");
  }
  assertAllowed(value, ["id", "name"], "outboundRule");
  const patch: { id?: string | null; name?: string | null } = {};
  if (Object.hasOwn(value, "id")) {
    patch.id = value.id === null ? null : requireText(value.id, "outboundRule.id", 128);
  }
  if (Object.hasOwn(value, "name")) {
    patch.name = value.name === null ? null : requireText(value.name, "outboundRule.name", 128);
  }
  if (!Object.hasOwn(value, "id") && !Object.hasOwn(value, "name")) {
    throw new HttpError(400, "VALIDATION_ERROR", "outboundRule requires id or name");
  }
  return patch;
}

function requireMetadata(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "metadata must be an object of strings");
  }
  const keys = Object.keys(value);
  if (keys.length > 32) {
    throw new HttpError(400, "VALIDATION_ERROR", "metadata has too many entries");
  }
  const out: Record<string, string> = {};
  for (const key of keys) {
    if (!METADATA_KEY.test(key)) {
      throw new HttpError(400, "VALIDATION_ERROR", "metadata key is invalid");
    }
    const entry = value[key];
    if (typeof entry !== "string" || entry.length > 1024 || CONTROL.test(entry)) {
      throw new HttpError(400, "VALIDATION_ERROR", `metadata.${key} must be a string`);
    }
    out[key] = entry;
  }
  return out;
}

function assertTimeline(record: {
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
}): void {
  const start = Date.parse(record.startedAt);
  if (record.answeredAt && Date.parse(record.answeredAt) < start) {
    throw new HttpError(400, "VALIDATION_ERROR", "answeredAt must be at or after startedAt");
  }
  if (record.endedAt && Date.parse(record.endedAt) < start) {
    throw new HttpError(400, "VALIDATION_ERROR", "endedAt must be at or after startedAt");
  }
  if (
    record.answeredAt &&
    record.endedAt &&
    Date.parse(record.endedAt) < Date.parse(record.answeredAt)
  ) {
    throw new HttpError(400, "VALIDATION_ERROR", "endedAt must be at or after answeredAt");
  }
}

function readMeasured(obj: Record<string, unknown>, record: CallRecord): void {
  for (const key of MEASURED_SECONDS) {
    if (Object.hasOwn(obj, key)) record[key] = requireDuration(obj[key], key);
  }
}

function readMeasuredPatch(obj: Record<string, unknown>, patch: CallPatch): void {
  for (const key of MEASURED_SECONDS) {
    if (!Object.hasOwn(obj, key)) continue;
    patch[key] = obj[key] === null ? null : requireDuration(obj[key], key);
  }
}

function durationFromTimestamps(startedAt: string, answeredAt: string | undefined, endedAt: string): number {
  const start = Date.parse(answeredAt ?? startedAt);
  const seconds = Math.floor((Date.parse(endedAt) - start) / 1000);
  if (seconds < 0 || seconds > DURATION_MAX) {
    throw new HttpError(400, "VALIDATION_ERROR", "durationSeconds is out of range for these timestamps");
  }
  return seconds;
}

function parseLimit(value: string | undefined): number {
  if (value === undefined) return 50;
  if (!/^[0-9]+$/.test(value)) {
    throw new HttpError(400, "VALIDATION_ERROR", "limit must be an integer from 1 to 100");
  }
  const limit = Number(value);
  if (limit < 1 || limit > 100) {
    throw new HttpError(400, "VALIDATION_ERROR", "limit must be an integer from 1 to 100");
  }
  return limit;
}

interface TokenPayload {
  callId: string;
  extension: string;
  startedAt: string;
  from: string | null;
  to: string | null;
}

function decodeNextToken(token: string): TokenPayload {
  if (token.length < 1 || token.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
  }
  if (!isPlainObject(parsed)) {
    throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
  }
  try {
    const callId = typeof parsed.callId === "string" ? assertCallId(parsed.callId) : null;
    const extension =
      typeof parsed.extension === "string" ? requireIdentifier(parsed.extension, "extension", 128) : null;
    const startedAt =
      typeof parsed.startedAt === "string" ? normalizeTimestamp(parsed.startedAt, "startedAt") : null;
    if (!callId || !extension || !startedAt) {
      throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
    }
    const from =
      parsed.from === null
        ? null
        : typeof parsed.from === "string"
          ? normalizeTimestamp(parsed.from, "from")
          : undefined;
    const to =
      parsed.to === null
        ? null
        : typeof parsed.to === "string"
          ? normalizeTimestamp(parsed.to, "to")
          : undefined;
    if (from === undefined || to === undefined) {
      throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
    }
    return { callId, extension, startedAt, from, to };
  } catch (err) {
    if (err instanceof HttpError) {
      throw new HttpError(400, "VALIDATION_ERROR", "nextToken is invalid");
    }
    throw err;
  }
}
