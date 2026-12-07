/** SUBSCRIBE / NOTIFY for watched extensions. Dialog first, then presence. */
import { Subscriber, SubscriptionState, UserAgent } from "sip.js";
import { dialUri } from "./targets";

export interface PresenceWatchTarget {
  id: string;
  extension: string;
  domain: string;
}

type PresenceEvent = "dialog" | "presence";

interface Slot {
  id: string;
  userAgent: UserAgent;
  target: PresenceWatchTarget;
  subscriber: Subscriber;
  event: PresenceEvent;
  intentional: boolean;
}

export class PresenceWatch {
  private readonly slots = new Map<string, Slot>();

  constructor(
    private readonly onNotify: (extensionId: string, contentType: string | undefined, body: string) => void,
  ) {}

  /** Start a subscription for each target that is not already active on this user agent. */
  arm(userAgent: UserAgent, targets: readonly PresenceWatchTarget[]): void {
    for (const target of targets) {
      const existing = this.slots.get(target.id);
      if (existing?.userAgent === userAgent) continue;
      if (existing) void this.drop([target.id]);
      this.start(userAgent, target, "dialog");
    }
  }

  /** Send SUBSCRIBE with Expires 0 and forget those subscriptions. */
  drop(ids: readonly string[]): Promise<void> {
    const slots: Slot[] = [];
    for (const id of ids) {
      const slot = this.slots.get(id);
      if (!slot) continue;
      this.slots.delete(id);
      slot.intentional = true;
      slots.push(slot);
    }
    return Promise.all(slots.map((slot) => finish(slot))).then(() => undefined);
  }

  private start(userAgent: UserAgent, target: PresenceWatchTarget, event: PresenceEvent): void {
    if (this.slots.has(target.id)) return;
    const uriText = dialUri(target.extension, target.domain);
    const uri = uriText ? UserAgent.makeURI(uriText) : undefined;
    if (!uri) return;
    let subscriber: Subscriber;
    try {
      subscriber = new Subscriber(userAgent, uri, event, {
        expires: 300,
        extraHeaders: [acceptHeader(event)],
      });
    } catch {
      return;
    }
    const slot: Slot = { id: target.id, userAgent, target, subscriber, event, intentional: false };
    this.slots.set(target.id, slot);
    subscriber.delegate = {
      onNotify: (notification) => {
        void notification.accept().catch(() => undefined);
        if (slot.intentional) return;
        this.onNotify(target.id, notification.request.getHeader("Content-Type"), notification.request.body ?? "");
      },
    };
    subscriber.stateChange.addListener((state) => {
      if (state !== SubscriptionState.Terminated || slot.intentional) return;
      if (this.slots.get(target.id) !== slot) return;
      this.slots.delete(target.id);
      void subscriber.dispose().catch(() => undefined);
      if (event === "dialog") this.start(userAgent, target, "presence");
    });
    void subscriber.subscribe();
  }
}

function acceptHeader(event: PresenceEvent): string {
  return event === "dialog" ? "Accept: application/dialog-info+xml" : "Accept: application/pidf+xml";
}

function finish(slot: Slot): Promise<void> {
  const ended = Promise.resolve()
    .then(() => slot.subscriber.unsubscribe())
    .then(() => slot.subscriber.dispose())
    .then(() => undefined)
    .catch(() => undefined);
  return Promise.race([ended, new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
}
