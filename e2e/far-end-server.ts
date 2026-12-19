import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const root = path.join(process.cwd(), "e2e");

export class FarEndServer {
  private server?: ReturnType<typeof createServer>;
  private bundle = "";
  port = 0;

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<string> {
    const built = await build({
      entryPoints: [path.join(root, "far-end/client.ts")],
      bundle: true,
      format: "esm",
      platform: "browser",
      write: false,
    });
    this.bundle = built.outputFiles[0]?.text ?? "";
    const html = readFileSync(path.join(root, "far-end/index.html"), "utf8");
    const server = createServer((request, response) => {
      if (request.url === "/client.js") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(this.bundle);
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end(html);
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
}
