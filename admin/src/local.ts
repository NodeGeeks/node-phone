import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createLocalAuthConfig } from "./auth.ts";
import { createHandler } from "./http.ts";
import { MemoryAdminStore } from "./memory-store.ts";

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";
const publicBaseUrl = process.env.PUBLIC_BASE_URL || `http://${host}:${port}`;
const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../web");

const handler = createHandler({
  store: new MemoryAdminStore(),
  auth: createLocalAuthConfig(process.env, publicBaseUrl),
});

const server = createServer((req, res) => {
  void serve(req, res);
});

server.listen(port, host, () => {
  console.log(`NodePhone admin portal: ${publicBaseUrl}/`);
  console.log("Local sign-in defaults to admin / nodephone-local unless ADMIN_USERNAME and ADMIN_PASSWORD are set.");
});

async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url || "/", publicBaseUrl);
  if (url.pathname.startsWith("/api/")) {
    const body = await readBody(req);
    const result = await handler({
      method: req.method || "GET",
      path: url.pathname,
      headers: flattenHeaders(req),
      query: Object.fromEntries(url.searchParams.entries()),
      body,
    });
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
    return;
  }
  const file = staticFile(url.pathname);
  try {
    const data = await readFile(path.join(webRoot, file));
    res.writeHead(200, { "content-type": contentType(file), "cache-control": "no-store" });
    res.end(data);
  } catch {
    const index = await readFile(path.join(webRoot, "index.html"));
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(index);
  }
}

function staticFile(pathname: string): string {
  if (pathname === "/" || pathname.startsWith("/i/")) return "index.html";
  return pathname.replace(/^\/+/, "");
}

function contentType(file: string): string {
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".html")) return "text/html; charset=utf-8";
  return "application/octet-stream";
}

function flattenHeaders(req: IncomingMessage): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers[key] = value;
    else if (Array.isArray(value)) headers[key] = value.join(", ");
  }
  return headers;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
