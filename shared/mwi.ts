/**
 * Message-waiting indication from RFC 3842.
 * A NOTIFY carries `Messages-Waiting` and `Voice-Message` in the body
 * (`application/simple-message-summary`) or, on some servers, as SIP headers.
 */

export interface VoiceMessageCounts {
  newMessages: number;
  oldMessages: number;
  /** Present when the header included the urgent pair, `(new/old)`. */
  urgentNew?: number;
  urgentOld?: number;
}

export interface MessageWaitingSummary {
  /** False when the NOTIFY says nothing new is waiting. */
  waiting: boolean;
  newCount?: number;
  oldCount?: number;
  urgentNew?: number;
  urgentOld?: number;
}

export interface MessageWaitingSource {
  /** NOTIFY body. Lines are `Messages-Waiting` and `Voice-Message`. */
  body?: string;
  /** SIP `Messages-Waiting` header, used when the body omits it. */
  messagesWaiting?: string;
  /** SIP `Voice-Message` header, used when the body omits it. */
  voiceMessage?: string;
}

/** Indicator stored for one registered account. Absent means the lamp is off. */
export interface VoicemailIndicator {
  accountId: string;
  newCount?: number;
  oldCount?: number;
  urgentNew?: number;
  urgentOld?: number;
}

const VOICE_MESSAGE = /^\s*(\d+)\s*\/\s*(\d+)(?:\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\))?(?:\s*;.*)?\s*$/;

/**
 * Parse a `Voice-Message` value, or a full `Voice-Message:` header line.
 * `2/8 (0/2)` is 2 new (0 urgent) and 8 old (2 urgent).
 */
export function parseVoiceMessageHeader(value: string): VoiceMessageCounts | undefined {
  const stripped = value.trim().replace(/^voice-message\s*:\s*/i, "");
  const match = VOICE_MESSAGE.exec(stripped);
  if (!match) return undefined;
  const counts: VoiceMessageCounts = {
    newMessages: Number(match[1]),
    oldMessages: Number(match[2]),
  };
  if (match[3] !== undefined && match[4] !== undefined) {
    counts.urgentNew = Number(match[3]);
    counts.urgentOld = Number(match[4]);
  }
  return counts;
}

/** Parse a message-summary body and optional SIP headers into a waiting decision. */
export function parseMessageWaiting(source: MessageWaitingSource): MessageWaitingSummary | undefined {
  const fromBody = parseSummaryBody(source.body ?? "");
  const messagesWaiting = fromBody.messagesWaiting ?? parseWaitingFlag(source.messagesWaiting);
  const counts = fromBody.counts ?? (source.voiceMessage ? parseVoiceMessageHeader(source.voiceMessage) : undefined);
  const waiting = waitingFrom(messagesWaiting, counts);
  if (waiting === undefined) return undefined;
  const summary: MessageWaitingSummary = { waiting };
  if (!counts) return summary;
  summary.newCount = counts.newMessages;
  summary.oldCount = counts.oldMessages;
  if (counts.urgentNew !== undefined && counts.urgentOld !== undefined) {
    summary.urgentNew = counts.urgentNew;
    summary.urgentOld = counts.urgentOld;
  }
  return summary;
}

/**
 * Turn the lamp on or off for one account.
 * A summary that is not waiting removes that account. Other accounts stay.
 */
export function applyMessageWaiting(
  indicators: readonly VoicemailIndicator[],
  accountId: string,
  summary: MessageWaitingSummary,
): VoicemailIndicator[] {
  if (!summary.waiting) return clearMessageWaiting(indicators, accountId);
  const next: VoicemailIndicator = { accountId };
  if (summary.newCount !== undefined && summary.oldCount !== undefined) {
    next.newCount = summary.newCount;
    next.oldCount = summary.oldCount;
    if (summary.urgentNew !== undefined && summary.urgentOld !== undefined) {
      next.urgentNew = summary.urgentNew;
      next.urgentOld = summary.urgentOld;
    }
  }
  const replaced = indicators.map((item) => (item.accountId === accountId ? next : item));
  return indicators.some((item) => item.accountId === accountId) ? replaced : [...replaced, next];
}

/** Drop the indicator for an account that unregistered. */
export function clearMessageWaiting(
  indicators: readonly VoicemailIndicator[],
  accountId: string,
): VoicemailIndicator[] {
  return indicators.filter((item) => item.accountId !== accountId);
}

function parseSummaryBody(body: string): { messagesWaiting?: boolean; counts?: VoiceMessageCounts } {
  let messagesWaiting: boolean | undefined;
  let counts: VoiceMessageCounts | undefined;
  for (const line of body.split(/\r\n|\n|\r/)) {
    const match = /^\s*([A-Za-z0-9-]+)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const name = match[1].toLowerCase();
    if (name === "messages-waiting" && messagesWaiting === undefined) {
      const flag = parseWaitingFlag(match[2]);
      if (flag !== undefined) messagesWaiting = flag;
    } else if (name === "voice-message" && !counts) {
      const parsed = parseVoiceMessageHeader(match[2]);
      if (parsed) counts = parsed;
    }
  }
  return { messagesWaiting, counts };
}

function parseWaitingFlag(value: string | undefined): boolean | undefined {
  if (!value) return undefined;
  const token = value.trim().split(/[\s;]/)[0]?.toLowerCase();
  if (token === "yes") return true;
  if (token === "no") return false;
  return undefined;
}

/**
 * `Voice-Message` new count `0` and `Messages-Waiting: no` both mean the lamp is off.
 * `Messages-Waiting: yes` without a count leaves the lamp on with no numbers.
 */
function waitingFrom(messagesWaiting: boolean | undefined, counts: VoiceMessageCounts | undefined): boolean | undefined {
  if (counts && counts.newMessages === 0) return false;
  if (messagesWaiting === false) return false;
  if (messagesWaiting === true) return true;
  if (counts && counts.newMessages > 0) return true;
  return undefined;
}
