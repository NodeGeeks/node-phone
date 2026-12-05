import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  authorizeCallControl,
  parseCallControlRequest,
  type CallControlCommand,
  type CallControlResponse,
  type CallControlState,
} from "../shared/call-control";

const BODY_MAX = 8192;

export interface CallControlServerOptions {
  token: () => string;
  handle: (command: CallControlCommand) => Promise<CallControlResponse>;
  log?: (line: string) => void;
}

/**
 * HTTP API bound to 127.0.0.1. A bearer token and a loopback Host are required.
 * Browser Origin headers are rejected so a web page cannot drive the phone.
 */
export class CallControlServer {
  private server?: ReturnType<typeof createServer>;
  private latest: CallControlState | null = null;
  private readonly clients = new Set<ServerResponse>();
  private heartbeat?: ReturnType<typeof setInterval>;

  constructor(private readonly options: CallControlServerOptions) {}

  start(port: number): Promise<number> {
    if (this.server) return Promise.resolve(this.port());
    const server = createServer((request, response) => {
      void this.onRequest(request, response);
    });
    server.requestTimeout = 10_000;
    server.headersTimeout = 5_000;
    this.server = server;
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) client.write(": ping\n\n");
    }, 15_000);
    this.heartbeat.unref();
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve(this.port());
      });
    });
  }

  port(): number {
    const address = this.server?.address();
    return address && typeof address === "object" ? address.port : 0;
  }

  publish(state: CallControlState): void {
    this.latest = state;
    const frame = `event: phone\ndata: ${JSON.stringify(state)}\n\n`;
    for (const client of this.clients) client.write(frame);
  }

  async stop(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
    for (const client of this.clients) client.end();
    this.clients.clear();
    const server = this.server;
    this.server = undefined;
    this.latest = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private async onRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? "GET";
    const path = request.url ?? "/";
    const denied = authorizeCallControl({
      authorization: header(request, "authorization"),
      host: header(request, "host"),
      origin: header(request, "origin"),
      token: this.options.token(),
    });
    if (denied) {
      this.finish(response, denied, method, path);
      return;
    }
    if (method === "GET" && route(path) === "/v1/phone") {
      if (!this.latest) {
        this.finish(response, { status: 503, body: { error: "The phone has not reported state yet." } }, method, path);
        return;
      }
      this.finish(response, { status: 200, body: this.latest as unknown as Record<string, unknown> }, method, path);
      return;
    }
    if (method === "GET" && route(path) === "/v1/events") {
      this.stream(request, response);
      return;
    }
    let body: unknown;
    try {
      body = await readBody(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The body could not be read.";
      const status = message.includes("large") ? 413 : 400;
      this.finish(response, { status, body: { error: message } }, method, path);
      return;
    }
    const command = parseCallControlRequest(method, path, body);
    if ("status" in command) {
      this.finish(response, command, method, path);
      return;
    }
    try {
      this.finish(response, await this.options.handle(command), method, path);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The phone could not complete that request.";
      this.finish(response, { status: 503, body: { error: message } }, method, path);
    }
  }

  private stream(request: IncomingMessage, response: ServerResponse): void {
    if (this.clients.size >= 8) {
      this.finish(response, { status: 429, body: { error: "Too many event listeners." } }, "GET", "/v1/events");
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    this.clients.add(response);
    response.write(": open\n\n");
    if (this.latest) response.write(`event: phone\ndata: ${JSON.stringify(this.latest)}\n\n`);
    const done = () => this.clients.delete(response);
    response.on("close", done);
    request.on("close", done);
  }

  private finish(response: ServerResponse, result: CallControlResponse, method: string, path: string): void {
    const routePath = route(path);
    this.options.log?.(`${method} ${routePath} ${result.status}`);
    response.writeHead(result.status, { "content-type": "application/json" });
    response.end(JSON.stringify(result.body));
  }
}

function route(path: string): string {
  return path.split("?")[0]?.replace(/\/+$/, "") || "/";
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" ? value : undefined;
}

function readBody(request: IncomingMessage): Promise<unknown | undefined> {
  const length = Number(request.headers["content-length"] ?? 0);
  if (request.method === "GET" || request.method === "HEAD" || length === 0) return Promise.resolve(undefined);
  const type = request.headers["content-type"] ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return Promise.reject(new Error("Content-Type must be application/json."));
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > BODY_MAX) {
        reject(new Error("The body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw) as unknown);
      } catch {
        reject(new Error("Body must be JSON."));
      }
    });
    request.on("error", () => reject(new Error("The body could not be read.")));
  });
}
