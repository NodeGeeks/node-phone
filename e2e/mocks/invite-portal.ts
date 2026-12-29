import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";

export interface MockInviteAccount {
  displayName: string;
  username: string;
  authUsername?: string;
  password: string;
  domain: string;
  transport: "udp" | "tcp" | "tls" | "ws" | "wss";
  websocketUrl?: string;
  trustedCertificatePem?: string;
}

interface StoredInvite {
  account: MockInviteAccount;
  redeemed: boolean;
}

/** Local stand-in for the admin portal one-time invite. The QR payload is the /i/{token} URL. */
export class MockInvitePortal {
  private server?: ReturnType<typeof createServer>;
  private port = 0;
  private readonly invites = new Map<string, StoredInvite>();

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

  issue(account: MockInviteAccount): string {
    const token = randomBytes(16).toString("hex");
    this.invites.set(token, { account, redeemed: false });
    return `${this.url}/i/${token}`;
  }

  private async onRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", this.url);
    const redeem = url.pathname.match(/^\/api\/invites\/([^/]+)\/redeem$/);
    if (method === "POST" && redeem) {
      const token = decodeURIComponent(redeem[1] ?? "");
      const invite = this.invites.get(token);
      if (!invite) {
        json(response, 404, { error: "Invite not found." });
        return;
      }
      if (invite.redeemed) {
        json(response, 410, { error: "This invite was already used." });
        return;
      }
      invite.redeemed = true;
      json(response, 200, {
        displayName: invite.account.displayName,
        username: invite.account.username,
        authUsername: invite.account.authUsername ?? "",
        password: invite.account.password,
        domain: invite.account.domain,
        transport: invite.account.transport,
        websocketUrl: invite.account.websocketUrl ?? "",
        trustedCertificatePem: invite.account.trustedCertificatePem ?? "",
      });
      return;
    }
    json(response, 404, { error: "Not found." });
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}
