import { redactSecrets, type CallRecordsConfig } from "./call-records-config";
import { signAwsRequest } from "./sigv4";
import type { CreateCallBody, PatchCallBody } from "../shared/call-records";

const CALL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$/;

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Posts and patches call records. A missing configuration or a failed write
 * does not throw: the phone call keeps going and local history is untouched.
 */
export class CallRecordsSync {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly known = new Set<string>();
  private readonly skipped = new Set<string>();
  private readonly early = new Map<string, PatchCallBody[]>();
  private announcedSkip = false;

  constructor(
    private readonly resolveConfig: () => Promise<CallRecordsConfig | null> | CallRecordsConfig | null,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly log: (line: string) => void = (line) => console.warn(line),
  ) {}

  create(body: unknown): Promise<boolean> {
    if (!isCreateBody(body)) {
      this.log("Call records create payload was not sent.");
      return Promise.resolve(false);
    }
    const callId = body.callId;
    let accepted = false;
    this.known.add(callId);
    this.enqueue(callId, async () => {
      accepted = await this.sendCreate(body);
      if (!accepted) this.skipped.add(callId);
    });
    const queued = this.early.get(callId);
    if (queued) {
      this.early.delete(callId);
      for (const patch of queued) {
        this.enqueue(callId, async () => {
          await this.sendPatch(callId, patch);
        });
      }
    }
    return (this.chains.get(callId) ?? Promise.resolve()).then(() => accepted);
  }

  patch(callId: string, body: unknown): Promise<boolean> {
    const patch = sanitizePatch(body);
    if (!CALL_ID.test(callId) || !patch) {
      this.log("Call records update payload was not sent.");
      return Promise.resolve(false);
    }
    if (!this.known.has(callId)) {
      const list = this.early.get(callId) ?? [];
      if (list.length < 20) list.push(patch);
      this.early.set(callId, list);
      return Promise.resolve(true);
    }
    let accepted = false;
    this.enqueue(callId, async () => {
      accepted = await this.sendPatch(callId, patch);
    });
    return (this.chains.get(callId) ?? Promise.resolve()).then(() => accepted);
  }

  private async sendCreate(body: CreateCallBody): Promise<boolean> {
    const config = await this.config();
    if (!config) return false;
    const status = await this.request(config, "POST", "/calls", body);
    return status === 201 || status === 409;
  }

  private async sendPatch(callId: string, body: PatchCallBody): Promise<boolean> {
    if (this.skipped.has(callId)) return false;
    const config = await this.config();
    if (!config) return false;
    const status = await this.request(config, "PATCH", `/calls/${encodeURIComponent(callId)}`, body);
    return status === 200;
  }

  private async config(): Promise<CallRecordsConfig | null> {
    try {
      const config = await this.resolveConfig();
      if (!config && !this.announcedSkip) {
        this.announcedSkip = true;
        this.log("Call records API is not configured. Remote call records are skipped.");
      }
      return config;
    } catch (error) {
      this.log(this.safeLine(error, null));
      return null;
    }
  }

  private async request(config: CallRecordsConfig, method: string, path: string, body: unknown): Promise<number> {
    const payload = JSON.stringify(body);
    const url = endpoint(config.apiBaseUrl, path);
    const signed = signAwsRequest({
      method,
      url,
      region: config.region,
      service: "execute-api",
      body: payload,
      headers: { "content-type": "application/json" },
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        sessionToken: config.sessionToken,
      },
    });
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(signed)) {
      if (name === "host") continue;
      headers[name] = value;
    }
    try {
      const response = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body: payload,
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.status !== 201 && response.status !== 200 && response.status !== 409) {
        this.log(`Call records ${method} ${url.pathname} failed (${response.status}).`);
      }
      return response.status;
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      this.log(timedOut ? `Call records ${method} ${url.pathname} failed (timeout).` : this.safeLine(error, config));
      return 0;
    }
  }

  private safeLine(error: unknown, config: CallRecordsConfig | null): string {
    const raw = error instanceof Error ? error.message : "Call records request failed.";
    const secrets = config ? [config.secretAccessKey, config.sessionToken ?? "", config.accessKeyId] : [];
    return redactSecrets(raw, secrets);
  }

  private enqueue(callId: string, task: () => Promise<void>): void {
    const previous = this.chains.get(callId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.chains.set(callId, next);
  }
}

function endpoint(base: string, path: string): URL {
  const url = new URL(base);
  const prefix = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}${path.startsWith("/") ? path : `/${path}`}`;
  return url;
}

function isCreateBody(value: unknown): value is CreateCallBody {
  if (!isRecord(value)) return false;
  return (
    typeof value.callId === "string" &&
    typeof value.extension === "string" &&
    (value.direction === "inbound" || value.direction === "outbound") &&
    isRecord(value.remoteParty) &&
    typeof value.remoteParty.number === "string" &&
    typeof value.startedAt === "string" &&
    typeof value.disposition === "string"
  );
}

function sanitizePatch(value: unknown): PatchCallBody | null {
  if (!isRecord(value) || Object.hasOwn(value, "callId")) return null;
  const allowed = [
    "extension",
    "account",
    "direction",
    "remoteParty",
    "queueName",
    "queueExtension",
    "outboundRule",
    "startedAt",
    "answeredAt",
    "endedAt",
    "holdSeconds",
    "muteSeconds",
    "ringSeconds",
    "talkSeconds",
    "queueWaitSeconds",
    "earlyMediaSeconds",
    "disposition",
    "sipCallId",
    "metadata",
  ] as const;
  const patch: PatchCallBody = {};
  for (const key of allowed) {
    if (value[key] !== undefined) patch[key] = value[key] as never;
  }
  return Object.keys(patch).length > 0 ? patch : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
