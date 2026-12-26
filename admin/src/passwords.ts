/**
 * 3CX XAPI publishes AuthPassword as a string on Pbx.User. A live PBX may
 * instead return Pbx.ConcealedPassword ({ Concealed, Value }) or omit the
 * secret. Treat anything that is not a usable plaintext string as concealed
 * or missing. Never invent a password from a concealed field.
 */

export type ParsedPassword =
  | { state: "known"; password: string }
  | { state: "concealed"; note: string }
  | { state: "missing"; note: string };

const CONCEALED_NOTE =
  "3CX concealed AuthPassword. The live PBX did not return the SIP secret. Set a new secret and rotate it on the PBX.";
const MISSING_NOTE = "No SIP password is stored for this user. Set a secret before creating an invite.";

export function parseAuthPassword(value: unknown): ParsedPassword {
  if (value == null) {
    return { state: "missing", note: MISSING_NOTE };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return { state: "missing", note: MISSING_NOTE };
    if (isPlaceholder(trimmed)) {
      return { state: "concealed", note: CONCEALED_NOTE };
    }
    return { state: "known", password: trimmed };
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const odataType = typeof record["@odata.type"] === "string" ? record["@odata.type"] : "";
    const concealedFlag = record.Concealed === true || record.concealed === true;
    const nested = record.Value ?? record.value;
    if (concealedFlag || /ConcealedPassword/i.test(odataType)) {
      if (typeof nested === "string" && nested.trim() && !isPlaceholder(nested.trim()) && record.Concealed !== true) {
        return { state: "known", password: nested.trim() };
      }
      return { state: "concealed", note: CONCEALED_NOTE };
    }
    if (typeof nested === "string") return parseAuthPassword(nested);
    return { state: "concealed", note: CONCEALED_NOTE };
  }
  return { state: "concealed", note: CONCEALED_NOTE };
}

export function parseLabPassword(value: unknown): ParsedPassword {
  if (typeof value === "string" && value.trim()) {
    return { state: "known", password: value.trim() };
  }
  return {
    state: "missing",
    note: "FreePBX/Asterisk lab-style users need a SIP password. Enter the secret from the PBX, the same way the local lab lists username and password.",
  };
}

function isPlaceholder(value: string): boolean {
  return /^[*•xX]+$/.test(value) || value === "concealed" || value === "[concealed]";
}

export { CONCEALED_NOTE, MISSING_NOTE };
