import { writeFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { app } from "electron";

const moduleUrl = process.env.NODEPHONE_PERSISTENCE_MODULE;
const resultPath = process.env.NODEPHONE_PERSISTENCE_RESULT;

function fail(message) {
  if (resultPath) writeFileSync(resultPath, JSON.stringify([message]));
  app.exit(2);
}

// Electron does not emit ready until the entry module finishes evaluating.
// Awaiting whenReady at the top level deadlocks, so the work starts from ready.
app.whenReady().then(async () => {
  if (!moduleUrl || !resultPath) {
    fail("Persistence probe is missing its module or result path.");
    return;
  }
  try {
    const loaded = await import(pathToFileURL(moduleUrl).href);
    const store = new loaded.PhoneStore();
    const accountId = store.listAccounts()[0]?.id ?? "missing";
    const errors = [];
    for (const entry of [
      { id: "  ", accountId, extension: "1002", label: "Desk" },
      { id: "watch-bad", accountId, extension: "not a uri", label: "Desk" },
      { id: "watch-long", accountId, extension: "1002", label: "x".repeat(81) },
    ]) {
      try {
        store.saveWatchedExtension(entry);
        errors.push("saved");
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    writeFileSync(resultPath, JSON.stringify(errors));
    app.exit(0);
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
});
