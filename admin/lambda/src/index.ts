import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createLocalAuthConfig } from "../../src/auth.ts";
import { DynamoAdminStore } from "../../src/dynamo-store.ts";
import { createHandler, type HttpResponse } from "../../src/http.ts";

type Handler = (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2>;

let cached: Handler | undefined;

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
  try {
    if (!cached) cached = await boot();
    return await cached(event);
  } catch (err) {
    console.error(JSON.stringify({ message: "handler init failed", name: err instanceof Error ? err.name : "Error" }));
    return {
      statusCode: 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify({ error: "Internal error", code: "INTERNAL" }),
    };
  }
}

async function boot(): Promise<Handler> {
  const tableName = process.env.TABLE_NAME;
  const secretArn = process.env.ENCRYPTION_SECRET_ARN;
  if (!tableName || !secretArn) throw new Error("TABLE_NAME and ENCRYPTION_SECRET_ARN are required");
  const secrets = new SecretsManagerClient({});
  const secret = await secrets.send(new GetSecretValueCommand({ SecretId: secretArn }));
  const encryptionKey = secret.SecretString;
  if (!encryptionKey) throw new Error("encryption secret is empty");
  const publicBaseUrl = process.env.PUBLIC_BASE_URL || "";
  const store = new DynamoAdminStore(
    DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } }),
    tableName,
    encryptionKey,
  );
  const api = createHandler({
    store,
    auth: createLocalAuthConfig({ ...process.env, AUTH_MODE: "cognito" }, publicBaseUrl),
  });
  const webRoot = path.join(__dirname, "web");
  return async (event) => {
    const method = event.requestContext?.http?.method ?? "GET";
    const rawPath = event.rawPath || "/";
    if (rawPath.startsWith("/api/")) {
      const result = await api({
        method,
        path: rawPath,
        headers: lowerHeaders(event.headers ?? {}),
        query: Object.fromEntries(
          Object.entries(event.queryStringParameters ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
        ),
        body: event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString("utf8") : (event.body ?? ""),
      });
      return toApi(result);
    }
    return serveStatic(webRoot, rawPath);
  };
}

async function serveStatic(webRoot: string, rawPath: string): Promise<APIGatewayProxyStructuredResultV2> {
  const relative = rawPath === "/" || rawPath.startsWith("/i/") ? "index.html" : rawPath.replace(/^\/+/, "");
  const file = path.normalize(relative);
  if (file.startsWith("..")) {
    return { statusCode: 404, headers: { "content-type": "text/plain" }, body: "Not found" };
  }
  try {
    const data = await readFile(path.join(webRoot, file));
    const type = file.endsWith(".css")
      ? "text/css; charset=utf-8"
      : file.endsWith(".js")
        ? "text/javascript; charset=utf-8"
        : file.endsWith(".svg")
          ? "image/svg+xml"
          : "text/html; charset=utf-8";
    const isText = type.startsWith("text/") || type.includes("svg") || type.includes("javascript");
    return {
      statusCode: 200,
      headers: { "content-type": type, "cache-control": "no-store" },
      body: isText ? data.toString("utf8") : data.toString("base64"),
      isBase64Encoded: !isText,
    };
  } catch {
    const index = await readFile(path.join(webRoot, "index.html"), "utf8");
    return { statusCode: 200, headers: { "content-type": "text/html; charset=utf-8" }, body: index };
  }
}

function toApi(result: HttpResponse): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode: result.statusCode,
    headers: result.headers,
    body: result.body,
  };
}

function lowerHeaders(headers: Record<string, string | undefined>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") next[key.toLowerCase()] = value;
  }
  return next;
}
