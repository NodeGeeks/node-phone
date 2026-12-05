import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

import type { CallStore } from "./types.ts";
import {
  applyPatch,
  assertCallId,
  encodeNextToken,
  HttpError,
  parseCreate,
  parseListQuery,
  parsePatch,
  readJsonBody,
} from "./validate.ts";

export interface HandlerDeps {
  store: CallStore;
  now?: () => Date;
}

export function createHandler(deps: HandlerDeps) {
  const now = deps.now ?? (() => new Date());
  return async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    try {
      return await dispatch(event, deps.store, now);
    } catch (err) {
      if (err instanceof HttpError) return json(err.statusCode, { error: err.message, code: err.code });
      console.error(
        JSON.stringify({
          message: "unhandled",
          name: err instanceof Error ? err.name : "Error",
          requestId: event.requestContext?.requestId,
          routeKey: event.routeKey,
        }),
      );
      return json(500, { error: "Internal error", code: "INTERNAL" });
    }
  };
}

async function dispatch(
  event: APIGatewayProxyEventV2,
  store: CallStore,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  const method = event.requestContext?.http?.method?.toUpperCase() ?? "";
  const path = event.rawPath ?? "";
  const routeKey = event.routeKey || `${method} ${path}`;

  switch (routeKey) {
    case "POST /calls":
      return createCall(event, store, now);
    case "GET /calls":
      return listCalls(event, store);
    case "GET /calls/{callId}":
      return getCall(event, store);
    case "PATCH /calls/{callId}":
      return patchCall(event, store, now);
    default:
      throw new HttpError(404, "NOT_FOUND", "Route not found");
  }
}

async function createCall(
  event: APIGatewayProxyEventV2,
  store: CallStore,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  assertJson(event);
  const record = parseCreate(readBody(event), now());
  const result = await store.create(record);
  if (result === "exists") {
    throw new HttpError(409, "CONFLICT", "A call record with this callId already exists");
  }
  return json(201, record, { location: `/calls/${encodeURIComponent(record.callId)}` });
}

async function getCall(
  event: APIGatewayProxyEventV2,
  store: CallStore,
): Promise<APIGatewayProxyStructuredResultV2> {
  const record = await store.get(callIdFrom(event));
  if (!record) throw new HttpError(404, "NOT_FOUND", "Call record not found");
  return json(200, record);
}

async function patchCall(
  event: APIGatewayProxyEventV2,
  store: CallStore,
  now: () => Date,
): Promise<APIGatewayProxyStructuredResultV2> {
  assertJson(event);
  const callId = callIdFrom(event);
  const existing = await store.get(callId);
  if (!existing) throw new HttpError(404, "NOT_FOUND", "Call record not found");
  const updated = applyPatch(existing, parsePatch(readBody(event)), now());
  const result = await store.replace(existing.version, updated);
  if (result === "ok") return json(200, updated);
  if (result === "missing") throw new HttpError(404, "NOT_FOUND", "Call record not found");
  throw new HttpError(409, "CONFLICT", "The call record was updated concurrently; fetch it and retry");
}

async function listCalls(
  event: APIGatewayProxyEventV2,
  store: CallStore,
): Promise<APIGatewayProxyStructuredResultV2> {
  const query = parseListQuery(event.queryStringParameters);
  const page = await store.list(query);
  const body: { items: typeof page.items; nextToken?: string } = { items: page.items };
  if (page.nextKey) body.nextToken = encodeNextToken(page.nextKey, query);
  return json(200, body);
}

function readBody(event: APIGatewayProxyEventV2): unknown {
  if (event.body == null || event.body === "") {
    throw new HttpError(400, "VALIDATION_ERROR", "Request body is required");
  }
  return readJsonBody(event.body, event.isBase64Encoded);
}

function assertJson(event: APIGatewayProxyEventV2): void {
  const header = headerValue(event, "content-type");
  if (!header) return;
  const media = header.split(";")[0]?.trim().toLowerCase() ?? "";
  if (media !== "application/json") {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type must be application/json");
  }
}

function headerValue(event: APIGatewayProxyEventV2, name: string): string | undefined {
  const headers = event.headers;
  if (!headers) return undefined;
  const direct = headers[name] ?? headers[name.toLowerCase()];
  return typeof direct === "string" ? direct : undefined;
}

function callIdFrom(event: APIGatewayProxyEventV2): string {
  const raw = event.pathParameters?.callId;
  if (!raw) throw new HttpError(400, "VALIDATION_ERROR", "callId is required");
  let value = raw;
  if (value.includes("%")) {
    try {
      value = decodeURIComponent(value);
    } catch {
      throw new HttpError(400, "VALIDATION_ERROR", "callId is invalid");
    }
  }
  return assertCallId(value);
}

function json(
  statusCode: number,
  body: unknown,
  extraHeaders?: Record<string, string>,
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}
