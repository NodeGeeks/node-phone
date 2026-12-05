import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";

import { buildListQuery } from "./query.ts";
import {
  DIRECTIONS,
  DISPOSITIONS,
  isPlainObject,
  type CallRecord,
  type CallStore,
  type Direction,
  type Disposition,
  type ListPage,
  type ListQuery,
  type OutboundRule,
  type PageKey,
  type RemoteParty,
} from "./types.ts";

export class DynamoCallStore implements CallStore {
  private readonly doc: DynamoDBDocumentClient;
  private readonly tableName: string;
  private readonly indexName: string;

  constructor(doc: DynamoDBDocumentClient, tableName: string, indexName: string) {
    this.doc = doc;
    this.tableName = tableName;
    this.indexName = indexName;
  }

  async create(record: CallRecord): Promise<"ok" | "exists"> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: record,
          ConditionExpression: "attribute_not_exists(callId)",
        }),
      );
      return "ok";
    } catch (err) {
      if (isConditionalCheckFailed(err)) return "exists";
      throw err;
    }
  }

  async get(callId: string): Promise<CallRecord | null> {
    const out = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { callId },
        ConsistentRead: true,
      }),
    );
    if (!out.Item) return null;
    return fromItem(out.Item);
  }

  async replace(
    expectedVersion: number,
    record: CallRecord,
  ): Promise<"ok" | "missing" | "conflict"> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: record,
          ConditionExpression: "attribute_exists(callId) AND version = :expectedVersion",
          ExpressionAttributeValues: { ":expectedVersion": expectedVersion },
        }),
      );
      return "ok";
    } catch (err) {
      if (!isConditionalCheckFailed(err)) throw err;
      const current = await this.get(record.callId);
      return current ? "conflict" : "missing";
    }
  }

  async list(query: ListQuery): Promise<ListPage> {
    const built = buildListQuery(this.indexName, query);
    const out = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: built.indexName,
        KeyConditionExpression: built.keyConditionExpression,
        ExpressionAttributeNames: built.expressionAttributeNames,
        ExpressionAttributeValues: built.expressionAttributeValues,
        Limit: built.limit,
        ScanIndexForward: built.scanIndexForward,
        ExclusiveStartKey: built.exclusiveStartKey,
      }),
    );
    return {
      items: (out.Items ?? []).map((item) => fromItem(item)),
      nextKey: out.LastEvaluatedKey ? pageKeyFromItem(out.LastEvaluatedKey) : undefined,
    };
  }
}

function isConditionalCheckFailed(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: string }).name === "ConditionalCheckFailedException"
  );
}

function fromItem(item: Record<string, unknown>): CallRecord {
  const remote = item.remoteParty;
  if (!isPlainObject(remote) || typeof remote.number !== "string" || remote.number.length === 0) {
    throw new Error("Call record is missing remoteParty.number");
  }
  const remoteParty: RemoteParty = { number: remote.number };
  if (typeof remote.displayName === "string" && remote.displayName.length > 0) {
    remoteParty.displayName = remote.displayName;
  }

  const record: CallRecord = {
    callId: readString(item, "callId"),
    extension: readString(item, "extension"),
    direction: readDirection(item.direction),
    remoteParty,
    startedAt: readString(item, "startedAt"),
    disposition: readDisposition(item.disposition),
    createdAt: readString(item, "createdAt"),
    updatedAt: readString(item, "updatedAt"),
    version: readVersion(item.version),
  };

  assignOptionalString(record, "account", item.account);
  assignOptionalString(record, "queueName", item.queueName);
  assignOptionalString(record, "queueExtension", item.queueExtension);
  assignOptionalString(record, "answeredAt", item.answeredAt);
  assignOptionalString(record, "endedAt", item.endedAt);
  assignOptionalString(record, "sipCallId", item.sipCallId);

  if (item.outboundRule !== undefined) record.outboundRule = readOutboundRule(item.outboundRule);
  if (item.durationSeconds !== undefined) record.durationSeconds = readDuration(item.durationSeconds);
  assignMeasured(record, item);
  if (item.metadata !== undefined) record.metadata = readMetadata(item.metadata);
  return record;
}

function readString(item: Record<string, unknown>, key: string): string {
  const value = item[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Call record is missing ${key}`);
  }
  return value;
}

function readDirection(value: unknown): Direction {
  if (typeof value !== "string" || !DIRECTIONS.includes(value as Direction)) {
    throw new Error("Call record has an invalid direction");
  }
  return value as Direction;
}

function readDisposition(value: unknown): Disposition {
  if (typeof value !== "string" || !DISPOSITIONS.includes(value as Disposition)) {
    throw new Error("Call record has an invalid disposition");
  }
  return value as Disposition;
}

function readVersion(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error("Call record has an invalid version");
  }
  return value;
}

const MEASURED_SECONDS = [
  "holdSeconds",
  "muteSeconds",
  "ringSeconds",
  "talkSeconds",
  "queueWaitSeconds",
  "earlyMediaSeconds",
] as const;

function readDuration(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error("Call record has an invalid durationSeconds");
  }
  return value;
}

function assignMeasured(record: CallRecord, item: Record<string, unknown>): void {
  for (const key of MEASURED_SECONDS) {
    if (item[key] === undefined) continue;
    record[key] = readDuration(item[key]);
  }
}

function readOutboundRule(value: unknown): OutboundRule {
  if (!isPlainObject(value)) throw new Error("Call record has an invalid outboundRule");
  const rule: OutboundRule = {};
  if (typeof value.id === "string" && value.id.length > 0) rule.id = value.id;
  if (typeof value.name === "string" && value.name.length > 0) rule.name = value.name;
  if (!rule.id && !rule.name) throw new Error("Call record has an empty outboundRule");
  return rule;
}

function readMetadata(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) throw new Error("Call record has invalid metadata");
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") throw new Error("Call record has invalid metadata");
    out[key] = entry;
  }
  return out;
}

function assignOptionalString(
  record: CallRecord,
  key: "account" | "queueName" | "queueExtension" | "answeredAt" | "endedAt" | "sipCallId",
  value: unknown,
): void {
  if (value === undefined) return;
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Call record has an invalid ${key}`);
  }
  record[key] = value;
}

function pageKeyFromItem(item: Record<string, unknown>): PageKey {
  const callId = item.callId;
  const extension = item.extension;
  const startedAt = item.startedAt;
  if (typeof callId !== "string" || typeof extension !== "string" || typeof startedAt !== "string") {
    throw new Error("DynamoDB returned an unexpected page key");
  }
  return { callId, extension, startedAt };
}
