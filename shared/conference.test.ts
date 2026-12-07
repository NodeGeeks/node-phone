import assert from "node:assert/strict";
import test from "node:test";
import {
  attachThirdCall,
  audioMix,
  conferenceRoster,
  conferenceStatusLabel,
  dialThirdParty,
  dropThirdParty,
  idleConference,
  joinThirdParty,
  originalStillConnected,
  usesLocalMix,
  type AudioMix,
  type ConferenceSeed,
  type ConferenceState,
} from "./conference";

const seed: ConferenceSeed = {
  selfNumber: "1001",
  selfName: "Desk",
  originalNumber: "1002",
  originalName: "Ada",
};

function party(state: ConferenceState, role: ConferenceState["parties"][number]["role"]) {
  const found = state.parties.find((item) => item.role === role);
  assert.ok(found, `missing ${role}`);
  return found;
}

function sinks(mixes: AudioMix[]): Record<string, string[]> {
  return Object.fromEntries(mixes.map((mix) => [mix.sink, mix.sources]));
}

test("conference state moves through idle, dialing, joined, and dropped", () => {
  const idle = idleConference(seed);
  assert.equal(idle.phase, "idle");
  assert.equal(party(idle, "self").status, "connected");
  assert.equal(party(idle, "original").name, "Ada");
  assert.equal(party(idle, "original").status, "connected");
  assert.equal(idle.parties.some((item) => item.role === "third"), false);
  assert.equal(usesLocalMix(idle), false);
  assert.equal(originalStillConnected(idle), true);
  assert.deepEqual(sinks(audioMix(idle)), { local: ["original"], original: ["mic"] });

  const dialing = dialThirdParty(idle, " 1003 ");
  assert.equal(dialing.phase, "dialing");
  assert.equal(conferenceStatusLabel(dialing), "Dialing third party");
  assert.equal(party(dialing, "original").status, "connected");
  assert.equal(party(dialing, "original").number, "1002");
  assert.equal(party(dialing, "third").status, "dialing");
  assert.equal(party(dialing, "third").number, "1003");
  assert.equal(usesLocalMix(dialing), false);
  assert.deepEqual(sinks(audioMix(dialing)), { local: ["original"], original: ["mic"] });
  const dialingRoster = conferenceRoster(dialing);
  assert.equal(dialingRoster.find((row) => row.role === "original")?.status, "connected");
  assert.equal(dialingRoster.find((row) => row.role === "third")?.droppable, true);

  const attached = attachThirdCall(dialing, "call-3");
  const joined = joinThirdParty(attached, { callId: "call-3", number: "1003", name: "Ben" });
  assert.equal(joined.phase, "joined");
  assert.equal(joined.thirdCallId, "call-3");
  assert.equal(conferenceStatusLabel(joined), "Conference");
  assert.equal(party(joined, "original").status, "connected");
  assert.equal(party(joined, "third").status, "connected");
  assert.equal(party(joined, "third").name, "Ben");
  assert.equal(usesLocalMix(joined), true);
  assert.equal(originalStillConnected(joined), true);
  assert.deepEqual(sinks(audioMix(joined)), {
    local: ["original", "third"],
    original: ["mic", "third"],
    third: ["mic", "original"],
  });
  for (const mix of audioMix(joined)) {
    if (mix.sink === "local") continue;
    assert.equal(mix.sources.includes(mix.sink), false);
  }
  const joinedRoster = conferenceRoster(joined);
  assert.deepEqual(
    joinedRoster.map((row) => row.name),
    ["You", "Ada", "Ben"],
  );
  assert.equal(joinedRoster.filter((row) => row.status === "connected").length, 3);

  const dropped = dropThirdParty(joined);
  assert.equal(dropped.phase, "dropped");
  assert.equal(dropped.thirdCallId, undefined);
  assert.equal(conferenceStatusLabel(dropped), "Third party dropped");
  assert.equal(party(dropped, "original").status, "connected");
  assert.equal(party(dropped, "original").number, "1002");
  assert.equal(party(dropped, "third").status, "dropped");
  assert.equal(usesLocalMix(dropped), false);
  assert.equal(originalStillConnected(dropped), true);
  assert.deepEqual(sinks(audioMix(dropped)), { local: ["original"], original: ["mic"] });
  const droppedRoster = conferenceRoster(dropped);
  assert.equal(droppedRoster.find((row) => row.role === "original")?.status, "connected");
  assert.equal(droppedRoster.find((row) => row.role === "third")?.status, "dropped");
  assert.equal(droppedRoster.find((row) => row.role === "third")?.droppable, false);
});

test("dropping a third party while they are still ringing leaves the original call up", () => {
  const dialing = dialThirdParty(idleConference(seed), "1003");
  const dropped = dropThirdParty(attachThirdCall(dialing, "call-3"));
  assert.equal(dropped.phase, "dropped");
  assert.equal(party(dropped, "original").status, "connected");
  assert.equal(party(dropped, "third").status, "dropped");
  assert.equal(audioMix(dropped).some((mix) => mix.sink === "third" || mix.sources.includes("third")), false);
});

test("another third party can be dialed after the previous one is dropped", () => {
  const dropped = dropThirdParty(dialThirdParty(idleConference(seed), "1003"));
  const again = dialThirdParty(dropped, "1004");
  assert.equal(again.phase, "dialing");
  assert.equal(party(again, "third").number, "1004");
  assert.equal(party(again, "third").status, "dialing");
  assert.equal(party(again, "original").status, "connected");
  assert.equal(again.parties.filter((item) => item.role === "third").length, 1);
});

test("a third party cannot be added twice, and a join requires dialing", () => {
  const dialing = dialThirdParty(idleConference(seed), "1003");
  assert.throws(() => dialThirdParty(dialing, "1004"), /Drop the current third party/);
  const joined = joinThirdParty(dialing, { callId: "call-3", number: "1003", name: "Ben" });
  assert.throws(() => dialThirdParty(joined, "1004"), /Drop the current third party/);
  assert.throws(() => joinThirdParty(joined, { callId: "call-4", number: "1004", name: "Cam" }), /only while they are being dialed/);
  assert.throws(() => dropThirdParty(idleConference(seed)), /no third party to drop/);
  assert.throws(() => dialThirdParty(idleConference(seed), "   "), /Enter a number/);
});
