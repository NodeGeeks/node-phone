import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";
import { _electron as electron } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";

const electronPath = createRequire(import.meta.url)("electron") as string;

test("dev renderer URL and missing preload fallback still open a window", { timeout: 60_000 }, async () => {
  const renderer = path.resolve("out/renderer");
  const server = createServer((request, response) => {
    const url = request.url === "/" ? "/index.html" : (request.url ?? "/index.html");
    const file = path.join(renderer, url.replace(/^\//, ""));
    try {
      const body = readFileSync(file);
      const type = file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html";
      response.writeHead(200, { "content-type": type });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("missing");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const userData = mkdtempSync(path.join(os.tmpdir(), "node-phone-dev-"));
  const app = await electron.launch({
    executablePath: electronPath,
    args: ["e2e/electron-boot.mjs", `--user-data-dir=${userData}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: `http://127.0.0.1:${port}/index.html` },
  });
  try {
    const page = await app.firstWindow();
    await page.getByText("SIP softphone", { exact: true }).waitFor({ timeout: 20_000 });
    assert.equal(await page.getByText("SIP softphone", { exact: true }).count(), 1);
  } finally {
    await app.close().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(userData, { recursive: true, force: true });
  }

  const missingData = mkdtempSync(path.join(os.tmpdir(), "node-phone-preload-"));
  const missing = await electron.launch({
    executablePath: electronPath,
    args: ["e2e/electron-boot.mjs", `--user-data-dir=${missingData}`],
    env: { ...process.env, ELECTRON_RENDERER_URL: "", NODEPHONE_MISSING_PRELOAD: "1" },
  });
  try {
    const page = await missing.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await new Promise((resolve) => setTimeout(resolve, 800));
  } finally {
    await missing.close().catch(() => undefined);
    rmSync(missingData, { recursive: true, force: true });
  }
});
