export const DIRECTIONS = ["inbound", "outbound"] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const DISPOSITIONS = [
  "ringing",
  "answered",
  "missed",
  "transferred",
  "failed",
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export interface RemoteParty {
  number: string;
  displayName?: string;
}

export interface OutboundRule {
  id?: string;
  name?: string;
}

/** JSON shape returned by the call records API. `version` is server-managed. */
export interface CallRecord {
  callId: string;
  extension: string;
  account?: string;
  direction: Direction;
  remoteParty: RemoteParty;
  queueName?: string;
  outboundRule?: OutboundRule;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  durationSeconds?: number;
  disposition: Disposition;
  sipCallId?: string;
  metadata?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface PageKey {
  callId: string;
  extension: string;
  startedAt: string;
}

export interface ListQuery {
  extension: string;
  from?: string;
  to?: string;
  limit: number;
  exclusiveStartKey?: PageKey;
}

export interface ListPage {
  items: CallRecord[];
  nextKey?: PageKey;
}

export interface CallStore {
  create(record: CallRecord): Promise<"ok" | "exists">;
  get(callId: string): Promise<CallRecord | null>;
  replace(
    expectedVersion: number,
    record: CallRecord,
  ): Promise<"ok" | "missing" | "conflict">;
  list(query: ListQuery): Promise<ListPage>;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
