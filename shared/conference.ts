/**
 * Three-party conference for one live call.
 *
 * The original party stays connected the whole time. Dialing a third number
 * does not hold or transfer them. When the third party answers, `audioMix`
 * is a full mix: each person hears the other two, and nobody hears themselves.
 * Dropping the third party leaves the original call up.
 *
 * This module has no SIP or audio I/O. The phone applies `audioMix` when
 * `usesLocalMix` is true and otherwise leaves the original media path alone.
 */

export type ConferencePhase = "idle" | "dialing" | "joined" | "dropped";

export type ConferenceRole = "self" | "original" | "third";

export type ConferencePartyStatus = "connected" | "dialing" | "dropped";

export interface ConferenceParty {
  role: ConferenceRole;
  number: string;
  name: string;
  status: ConferencePartyStatus;
}

export interface ConferenceState {
  phase: ConferencePhase;
  parties: ConferenceParty[];
  thirdCallId?: string;
}

export interface ConferenceSeed {
  selfNumber: string;
  selfName: string;
  originalNumber: string;
  originalName: string;
}

export interface ConferenceRosterRow {
  role: ConferenceRole;
  name: string;
  number: string;
  status: ConferencePartyStatus;
  droppable: boolean;
}

/** Who a mix is played to. `local` is this phone's speaker. */
export type MixSink = "local" | "original" | "third";

/** `mic` is this phone's microphone. The others are remote parties. */
export type MixSource = "mic" | "original" | "third";

export interface AudioMix {
  sink: MixSink;
  sources: MixSource[];
}

const NUMBER_MAX = 128;

export function idleConference(seed: ConferenceSeed): ConferenceState {
  return {
    phase: "idle",
    parties: [selfParty(seed), originalParty(seed)],
  };
}

export function dialThirdParty(state: ConferenceState, number: string): ConferenceState {
  const target = number.trim();
  if (!target || target.length > NUMBER_MAX) throw new Error("Enter a number to add.");
  if (state.phase === "dialing" || state.phase === "joined") {
    throw new Error("Drop the current third party before adding another.");
  }
  return {
    phase: "dialing",
    parties: [
      ...connectedPair(state),
      { role: "third", number: target, name: target, status: "dialing" },
    ],
  };
}

export function attachThirdCall(state: ConferenceState, callId: string): ConferenceState {
  if (state.phase !== "dialing") throw new Error("No third party is being dialed.");
  if (!callId.trim()) throw new Error("The third call has no id.");
  return { ...state, thirdCallId: callId };
}

export function joinThirdParty(
  state: ConferenceState,
  party: { callId: string; number: string; name: string },
): ConferenceState {
  if (state.phase !== "dialing") throw new Error("The third party can join only while they are being dialed.");
  const callId = party.callId.trim();
  if (!callId) throw new Error("The third call has no id.");
  const number = party.number.trim() || thirdNumber(state);
  const name = party.name.trim() || number;
  return {
    phase: "joined",
    thirdCallId: callId,
    parties: [
      ...connectedPair(state),
      { role: "third", number, name, status: "connected" },
    ],
  };
}

export function dropThirdParty(state: ConferenceState): ConferenceState {
  if (state.phase !== "dialing" && state.phase !== "joined") {
    throw new Error("There is no third party to drop.");
  }
  const third = state.parties.find((party) => party.role === "third");
  if (!third) throw new Error("There is no third party to drop.");
  return {
    phase: "dropped",
    parties: [...connectedPair(state), { ...third, status: "dropped" }],
  };
}

/** True only after the third party has answered and the browser should mix all three. */
export function usesLocalMix(state: ConferenceState): boolean {
  return state.phase === "joined";
}

/**
 * Routes for the current phase.
 * Idle, dialing, and dropped keep a normal two-party path so the original
 * call is unchanged. Joined feeds every party the other two.
 */
export function audioMix(state: ConferenceState): AudioMix[] {
  if (state.phase === "joined") {
    return [
      { sink: "local", sources: ["original", "third"] },
      { sink: "original", sources: ["mic", "third"] },
      { sink: "third", sources: ["mic", "original"] },
    ];
  }
  return [
    { sink: "local", sources: ["original"] },
    { sink: "original", sources: ["mic"] },
  ];
}

export function conferenceStatusLabel(state: ConferenceState): string | null {
  switch (state.phase) {
    case "dialing":
      return "Dialing third party";
    case "joined":
      return "Conference";
    case "dropped":
      return "Third party dropped";
    default:
      return null;
  }
}

export function conferenceRoster(state: ConferenceState): ConferenceRosterRow[] {
  return state.parties.map((party) => ({
    role: party.role,
    name: party.role === "self" ? "You" : party.name,
    number: party.number,
    status: party.status,
    droppable: party.role === "third" && (party.status === "dialing" || party.status === "connected"),
  }));
}

export function originalStillConnected(state: ConferenceState): boolean {
  return state.parties.some((party) => party.role === "original" && party.status === "connected");
}

function selfParty(seed: ConferenceSeed): ConferenceParty {
  return {
    role: "self",
    number: label(seed.selfNumber, "You"),
    name: label(seed.selfName, seed.selfNumber || "You"),
    status: "connected",
  };
}

function originalParty(seed: ConferenceSeed): ConferenceParty {
  return {
    role: "original",
    number: label(seed.originalNumber, "Unknown"),
    name: label(seed.originalName, seed.originalNumber || "Unknown"),
    status: "connected",
  };
}

function connectedPair(state: ConferenceState): ConferenceParty[] {
  const self = state.parties.find((party) => party.role === "self");
  const original = state.parties.find((party) => party.role === "original");
  if (!self || !original) throw new Error("Conference is missing a connected party.");
  return [
    { ...self, status: "connected" },
    { ...original, status: "connected" },
  ];
}

function thirdNumber(state: ConferenceState): string {
  return state.parties.find((party) => party.role === "third")?.number ?? "";
}

function label(value: string, fallback: string): string {
  const trimmed = value.trim();
  return trimmed || fallback;
}
