import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import type {
  AdminStore,
  ConnectionRecord,
  ConnectionSecrets,
  InviteRecord,
  UserRecord,
} from "./types.ts";

export class DynamoAdminStore implements AdminStore {
  constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly encryptionKey: string,
  ) {}

  async listConnections(): Promise<ConnectionRecord[]> {
    const result = await this.doc.send(
      new ScanCommand({
        TableName: this.tableName,
        FilterExpression: "entity = :entity",
        ExpressionAttributeValues: { ":entity": "connection" },
      }),
    );
    return (result.Items ?? []).map((item) => item.record as ConnectionRecord);
  }

  async getConnection(id: string): Promise<ConnectionRecord | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `CONN#${id}`, sk: "META" } }),
    );
    return (result.Item?.record as ConnectionRecord | undefined) ?? null;
  }

  async putConnection(record: ConnectionRecord, secrets: ConnectionSecrets): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: `CONN#${record.id}`,
          sk: "META",
          entity: "connection",
          record,
          secrets: encryptSecret(this.encryptionKey, JSON.stringify(secrets)),
        },
      }),
    );
  }

  async getConnectionSecrets(id: string): Promise<ConnectionSecrets | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `CONN#${id}`, sk: "META" } }),
    );
    const packed = result.Item?.secrets;
    if (typeof packed !== "string") return null;
    return JSON.parse(decryptSecret(this.encryptionKey, packed)) as ConnectionSecrets;
  }

  async listUsers(connectionId: string): Promise<UserRecord[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :sk)",
        ExpressionAttributeValues: { ":pk": `CONN#${connectionId}`, ":sk": "USER#" },
      }),
    );
    return (result.Items ?? []).map((item) => item.record as UserRecord);
  }

  async getUser(id: string): Promise<UserRecord | null> {
    const result = await this.doc.send(
      new ScanCommand({
        TableName: this.tableName,
        FilterExpression: "entity = :entity AND record.id = :id",
        ExpressionAttributeValues: { ":entity": "user", ":id": id },
      }),
    );
    return (result.Items?.[0]?.record as UserRecord | undefined) ?? null;
  }

  async putUser(record: UserRecord, sipPassword: string | null): Promise<void> {
    const existing = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: `CONN#${record.connectionId}`, sk: `USER#${record.extension}` },
      }),
    );
    const previous = typeof existing.Item?.sipPassword === "string" ? existing.Item.sipPassword : null;
    const packed =
      sipPassword != null ? encryptSecret(this.encryptionKey, sipPassword) : previous;
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: `CONN#${record.connectionId}`,
          sk: `USER#${record.extension}`,
          entity: "user",
          record,
          sipPassword: packed,
        },
      }),
    );
  }

  async getUserPassword(id: string): Promise<string | null> {
    const user = await this.getUser(id);
    if (!user) return null;
    const result = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: `CONN#${user.connectionId}`, sk: `USER#${user.extension}` },
      }),
    );
    const packed = result.Item?.sipPassword;
    if (typeof packed !== "string" || !packed) return null;
    return decryptSecret(this.encryptionKey, packed);
  }

  async putInvite(record: InviteRecord): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          pk: `INVITE#${record.tokenHash}`,
          sk: "META",
          entity: "invite",
          record,
          ttl: Math.floor(new Date(record.expiresAt).getTime() / 1000) + 86_400,
        },
      }),
    );
  }

  async getInvite(tokenHash: string): Promise<InviteRecord | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { pk: `INVITE#${tokenHash}`, sk: "META" } }),
    );
    return (result.Item?.record as InviteRecord | undefined) ?? null;
  }

  async consumeInvite(tokenHash: string, redeemedAt: string): Promise<InviteRecord | null> {
    try {
      const result = await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: `INVITE#${tokenHash}`, sk: "META" },
          UpdateExpression: "SET record.redeemedAt = :redeemedAt",
          ConditionExpression: "attribute_exists(pk) AND (attribute_not_exists(record.redeemedAt) OR record.redeemedAt = :empty)",
          ExpressionAttributeValues: { ":redeemedAt": redeemedAt, ":empty": null },
          ReturnValues: "ALL_NEW",
        }),
      );
      return (result.Attributes?.record as InviteRecord | undefined) ?? null;
    } catch (err) {
      const name = err && typeof err === "object" && "name" in err ? String(err.name) : "";
      if (name === "ConditionalCheckFailedException") return null;
      throw err;
    }
  }
}
