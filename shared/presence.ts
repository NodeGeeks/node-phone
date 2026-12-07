/** Busy-lamp state from a SIP NOTIFY body (dialog-info or PIDF). */

export interface WatchedExtension {
  id: string;
  accountId: string;
  /** Extension, feature code, or SIP URI on that account's PBX. */
  extension: string;
  label: string;
}

export type ExtensionPresenceState = "idle" | "ringing" | "on-call" | "unknown";

export interface ExtensionPresence extends WatchedExtension {
  state: ExtensionPresenceState;
}

export const WATCHED_EXTENSION_LIMIT = 64;

const ON_THE_PHONE = /<(?:[\w.-]+:)?on-the-phone\b/i;
const DIALOG_INFO = /<(?:[\w.-]+:)?dialog-info\b/i;
const PRESENCE_ROOT = /<(?:[\w.-]+:)?presence\b/i;
const BASIC_ELEMENT = /<(?:[\w.-]+:)?basic\b/i;

/** Extension user, feature code, or sip(s) URI. Empty when the text is not watchable. */
export function normalizeWatchedExtension(input: string): string | undefined {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 128) return undefined;
  if (/^sips?:/i.test(trimmed)) {
    const uri = trimmed.split(";")[0]?.trim() ?? "";
    if (!/^sips?:[^\s@;]+@[^\s/;?]+$/i.test(uri)) return undefined;
    return uri;
  }
  if (!/^[A-Za-z0-9+*#._~-]+$/.test(trimmed)) return undefined;
  return trimmed;
}

export function sameWatchedExtension(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * Classify one NOTIFY body.
 * Dialog `early`, `proceeding`, and `trying` are ringing. `confirmed` is on a call.
 * A full dialog document with no active dialog is idle. PIDF `open` is idle.
 * `on-the-phone` is on a call. Anything else, including PIDF `closed` alone, is unknown.
 */
export function classifyNotifyBody(contentType: string | undefined, body: string): ExtensionPresenceState {
  const text = prepareNotifyBody(body);
  if (!text.trim()) return "unknown";
  const type = (contentType ?? "").toLowerCase();
  const dialogType = type.includes("dialog-info");
  const presenceType = type.includes("pidf");
  if (dialogType && !presenceType) return classifyDialog(text);
  if (presenceType && !dialogType) return classifyPresence(text);
  if (DIALOG_INFO.test(text)) return classifyDialog(text);
  if (PRESENCE_ROOT.test(text) || BASIC_ELEMENT.test(text)) return classifyPresence(text);
  return "unknown";
}

/** Watched extensions plus the latest classified NOTIFY. State is not stored on disk. */
export class PresenceBook {
  private watched: WatchedExtension[] = [];
  private states = new Map<string, ExtensionPresenceState>();

  replaceWatched(watched: readonly WatchedExtension[]): void {
    const live = new Set(watched.map((item) => item.id));
    for (const id of this.states.keys()) {
      if (!live.has(id)) this.states.delete(id);
    }
    this.watched = watched.map((item) => ({ ...item }));
  }

  list(): ExtensionPresence[] {
    return this.watched.map((item) => ({
      ...item,
      state: this.states.get(item.id) ?? "unknown",
    }));
  }

  applyNotify(extensionId: string, contentType: string | undefined, body: string): ExtensionPresenceState | undefined {
    if (!this.watched.some((item) => item.id === extensionId)) return undefined;
    const state = classifyNotifyBody(contentType, body);
    this.states.set(extensionId, state);
    return state;
  }

  /** Drop live lamps when the account unregisters. The watch list stays. */
  noteUnregistered(accountId: string): void {
    for (const item of this.watched) {
      if (item.accountId === accountId) this.states.set(item.id, "unknown");
    }
  }
}

function prepareNotifyBody(body: string): string {
  return body.replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
}

function classifyDialog(body: string): ExtensionPresenceState {
  if (!DIALOG_INFO.test(body)) return "unknown";
  const phases = dialogPhases(body);
  const active = phases.filter((phase) => phase !== "terminated");
  if (active.some((phase) => phase === "early" || phase === "proceeding" || phase === "trying")) return "ringing";
  if (active.some((phase) => phase === "confirmed")) return "on-call";
  if (active.length > 0) return "unknown";
  return dialogRefreshMode(body) === "partial" ? "unknown" : "idle";
}

function classifyPresence(body: string): ExtensionPresenceState {
  if (ON_THE_PHONE.test(body)) return "on-call";
  const basics = presenceBasics(body);
  if (basics.length > 0 && basics.every((value) => value === "open")) return "idle";
  return "unknown";
}

function dialogPhases(body: string): string[] {
  const pattern = /<(?:[\w.-]+:)?state(?:\s[^>]*)?>\s*([^<]*?)\s*<\/(?:[\w.-]+:)?state>/gi;
  return [...body.matchAll(pattern)].map((match) => match[1]?.trim().toLowerCase() ?? "");
}

function presenceBasics(body: string): string[] {
  const pattern = /<(?:[\w.-]+:)?basic(?:\s[^>]*)?>\s*([^<]*?)\s*<\/(?:[\w.-]+:)?basic>/gi;
  return [...body.matchAll(pattern)].map((match) => match[1]?.trim().toLowerCase() ?? "");
}

function dialogRefreshMode(body: string): "full" | "partial" {
  const opened = body.match(/<(?:[\w.-]+:)?dialog-info\b([^>]*)>/i);
  const state = opened?.[1]?.match(/\bstate\s*=\s*["']([^"']+)["']/i)?.[1]?.trim().toLowerCase();
  return state === "partial" ? "partial" : "full";
}
