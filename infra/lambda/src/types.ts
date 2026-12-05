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
  /** Queue dialable extension. Not the registered SIP user in `extension`. */
  queueExtension?: string;
  outboundRule?: OutboundRule;
  startedAt: string;
  answeredAt?: string;
  endedAt?: string;
  /** Answer-to-end, or start-to-end if never answered. Includes hold. */
  durationSeconds?: number;
  /** Accumulated hold. Present only when a client measured it. */
  holdSeconds?: number;
  /** Accumulated mute. Present only when a client measured it. */
  muteSeconds?: number;
  /** Start until answer, or until a miss or failure. */
  ringSeconds?: number;
  /** Answered media time with hold removed. */
  talkSeconds?: number;
  /** Caller wait in queue, when the PBX reported it. */
  queueWaitSeconds?: number;
  /** Early media until answer or end, when early media was observed. */
  earlyMediaSeconds?: number;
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
