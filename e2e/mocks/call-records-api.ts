import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { signAwsRequest } from "../../electron/sigv4";

export interface MockAwsIdentity {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region: string;
}

export interface StoredCall {
  callId: string;
  body: Record<string, unknown>;
  patches: Record<string, unknown>[];
}

/**
 * In-memory stand-in for the call-records HTTP API.
 * Requests must carry a valid AWS Signature Version 4 `execute-api` signature.
 * This process does not deploy API Gateway, Lambda, or DynamoDB.
 */
export class MockCallRecordsApi {
  readonly identity: MockAwsIdentity;
  readonly calls = new Map<string, StoredCall>();
  readonly requests: Array<{ method: string; path: string; status: number }> = [];
  private server?: ReturnType<typeof createServer>;
  private port = 0;

  constructor(identity?: Partial<MockAwsIdentity>) {
    this.identity = {
      accessKeyId: identity?.accessKeyId ?? "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: identity?.secretAccessKey ?? "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      sessionToken: identity?.sessionToken,
      region: identity?.region ?? "us-west-2",
    };
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<string> {
    if (this.server) return this.url;
    const server = createServer((request, response) => {
      void this.onRequest(request, response);
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        const address = server.address();
        this.port = address && typeof address === "object" ? address.port : 0;
        resolve();
      });
    });
    return this.url;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  snapshot(): StoredCall[] {
    return [...this.calls.values()].map((item) => ({
      callId: item.callId,
      body: { ...item.body },
      patches: item.patches.map((patch) => ({ ...patch })),
    }));
  }

  private async onRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", this.url);
    const body = await readBody(request);
    const status = this.authorize(request, method, url, body) ?? this.route(method, url, body);
    this.requests.push({ method, path: url.pathname, status });
    const payload =
      status === 201 || status === 200
        ? JSON.stringify(this.calls.get(decodeURIComponent(url.pathname.split("/")[2] ?? ""))?.body ?? { ok: true })
        : JSON.stringify({ error: status === 403 ? "Forbidden" : "Request failed", code: status === 403 ? "FORBIDDEN" : "ERROR" });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(payload);
  }

  private authorize(request: IncomingMessage, method: string, url: URL, body: string): number | null {
    const headers = request.headers;
    const authorization = typeof headers.authorization === "string" ? headers.authorization : "";
    const amzDate = typeof headers["x-amz-date"] === "string" ? headers["x-amz-date"] : "";
    if (!authorization.startsWith("AWS4-HMAC-SHA256 ") || !amzDate) return 403;
    const signed = signAwsRequest({
      method,
      url: new URL(url.pathname + url.search, this.url),
      region: this.identity.region,
      service: "execute-api",
      body,
      headers: {
        "content-type": typeof headers["content-type"] === "string" ? headers["content-type"] : "application/json",
      },
      now: fromAmzDate(amzDate),
      credentials: {
        accessKeyId: this.identity.accessKeyId,
        secretAccessKey: this.identity.secretAccessKey,
        sessionToken: this.identity.sessionToken,
      },
    });
    if (signed.authorization !== authorization) return 403;
    if (this.identity.sessionToken) {
      const token = headers["x-amz-security-token"];
      if (token !== this.identity.sessionToken) return 403;
    }
    return null;
  }

  private route(method: string, url: URL, body: string): number {
    if (method === "POST" && url.pathname === "/calls") {
      const parsed = parseJson(body);
      const callId = typeof parsed?.callId === "string" ? parsed.callId : "";
      if (!callId) return 400;
      if (this.calls.has(callId)) return 409;
      this.calls.set(callId, { callId, body: parsed ?? {}, patches: [] });
      return 201;
    }
    const match = /^\/calls\/([^/]+)$/.exec(url.pathname);
    if (match?.[1] && method === "PATCH") {
      const callId = decodeURIComponent(match[1]);
      const current = this.calls.get(callId);
      if (!current) return 404;
      const parsed = parseJson(body) ?? {};
      current.body = { ...current.body, ...parsed };
      current.patches.push(parsed);
      return 200;
    }
    if (match?.[1] && method === "GET") {
      return this.calls.has(decodeURIComponent(match[1])) ? 200 : 404;
    }
    return 404;
  }
}

function parseJson(body: string): Record<string, unknown> | null {
  if (!body.trim()) return {};
  try {
    const value = JSON.parse(body) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function fromAmzDate(value: string): Date {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value);
  if (!match) return new Date();
  return new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}
