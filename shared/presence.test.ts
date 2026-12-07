import assert from "node:assert/strict";
import test from "node:test";
import { classifyNotifyBody, PresenceBook, type WatchedExtension } from "./presence";

const DIALOG = "application/dialog-info+xml";
const PIDF = "application/pidf+xml";

function dialogInfo(state: "full" | "partial" | undefined, dialogs: string): string {
  const attribute = state ? ` state="${state}"` : "";
  return `<?xml version="1.0"?>
<dialog-info xmlns="urn:ietf:params:xml:ns:dialog-info" version="1"${attribute} entity="sip:1001@pbx.example">
${dialogs}
</dialog-info>`;
}

function dialog(id: string, phase: string): string {
  return `  <dialog id="${id}" call-id="${id}" direction="recipient"><state>${phase}</state></dialog>`;
}

function pidf(inner: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<presence xmlns="urn:ietf:params:xml:ns:pidf"
          xmlns:dm="urn:ietf:params:xml:ns:pidf:data-model"
          xmlns:rpid="urn:ietf:params:xml:ns:pidf:rpid"
          entity="sip:1001@pbx.example">
  <tuple id="t1">
    <status>${inner}</status>
  </tuple>
</presence>`;
}

const watched: WatchedExtension[] = [
  { id: "a", accountId: "acct-1", extension: "1001", label: "Front desk" },
  { id: "b", accountId: "acct-1", extension: "1002", label: "" },
  { id: "c", accountId: "acct-2", extension: "2001", label: "Lab" },
];

test("full dialog-info with no dialogs is idle", () => {
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", "")), "idle");
});

test("full dialog-info with only terminated dialogs is idle", () => {
  const body = dialogInfo("full", dialog("old", "terminated"));
  assert.equal(classifyNotifyBody("application/dialog-info+xml;charset=UTF-8", body), "idle");
});

test("dialog early, proceeding, and trying are ringing", () => {
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "early"))), "ringing");
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "proceeding"))), "ringing");
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "Early"))), "ringing");
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "trying"))), "ringing");
});

test("dialog confirmed is on a call, and ringing wins when another dialog is early", () => {
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "confirmed"))), "on-call");
  const both = dialogInfo("full", `${dialog("a", "confirmed")}\n${dialog("b", "early")}`);
  assert.equal(classifyNotifyBody(DIALOG, both), "ringing");
  const replaced = dialogInfo("full", `${dialog("old", "terminated")}\n${dialog("new", "confirmed")}`);
  assert.equal(classifyNotifyBody(undefined, replaced), "on-call");
});

test("partial dialog-info classifies active dialogs and stays unknown when it only ends one", () => {
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("partial", dialog("a", "confirmed"))), "on-call");
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("partial", dialog("a", "terminated"))), "unknown");
});

test("an unrecognized dialog state is unknown", () => {
  assert.equal(classifyNotifyBody(DIALOG, dialogInfo("full", dialog("a", "holding"))), "unknown");
});

test("PIDF open is idle and on-the-phone is on a call", () => {
  assert.equal(classifyNotifyBody(PIDF, pidf("<basic>open</basic>")), "idle");
  const busy = `${pidf("<basic>closed</basic>")}`.replace(
    "</presence>",
    "<dm:person id=\"p1\"><rpid:activities><rpid:on-the-phone/></rpid:activities></dm:person></presence>",
  );
  assert.equal(classifyNotifyBody(PIDF, busy), "on-call");
});

test("PIDF closed without an on-the-phone activity is unknown", () => {
  assert.equal(classifyNotifyBody(PIDF, pidf("<basic>closed</basic>")), "unknown");
});

test("empty and non-presence NOTIFY bodies are unknown", () => {
  assert.equal(classifyNotifyBody(DIALOG, ""), "unknown");
  assert.equal(classifyNotifyBody(DIALOG, "   "), "unknown");
  assert.equal(classifyNotifyBody("text/plain", "confirmed"), "unknown");
  assert.equal(classifyNotifyBody(DIALOG, "not xml"), "unknown");
});

test("noteUnregistered clears lamps for that account and keeps the watch list", () => {
  const book = new PresenceBook();
  book.replaceWatched(watched);
  assert.equal(book.applyNotify("a", DIALOG, dialogInfo("full", dialog("a", "confirmed"))), "on-call");
  assert.equal(book.applyNotify("b", DIALOG, dialogInfo("full", dialog("b", "early"))), "ringing");
  assert.equal(book.applyNotify("c", PIDF, pidf("<basic>open</basic>")), "idle");

  book.noteUnregistered("acct-1");

  const states = Object.fromEntries(book.list().map((item) => [item.id, item.state]));
  assert.deepEqual(states, { a: "unknown", b: "unknown", c: "idle" });
  assert.deepEqual(
    book.list().map((item) => item.extension),
    ["1001", "1002", "2001"],
  );

  assert.equal(book.applyNotify("a", DIALOG, dialogInfo("full", "")), "idle");
  assert.equal(book.list().find((item) => item.id === "a")?.state, "idle");
  assert.equal(book.applyNotify("missing", DIALOG, dialogInfo("full", "")), undefined);
});

test("removing a watched extension drops its lamp", () => {
  const book = new PresenceBook();
  book.replaceWatched(watched);
  book.applyNotify("b", DIALOG, dialogInfo("full", dialog("b", "confirmed")));
  book.replaceWatched(watched.filter((item) => item.id !== "b"));
  assert.deepEqual(
    book.list().map((item) => item.id),
    ["a", "c"],
  );
  assert.equal(book.applyNotify("b", DIALOG, dialogInfo("full", dialog("b", "early"))), undefined);
});
