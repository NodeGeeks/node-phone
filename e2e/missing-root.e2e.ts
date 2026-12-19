import { build } from "esbuild";
import { createServer } from "node:http";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";

test("renderer boot throws when the root element is missing", { timeout: 30_000 }, async () => {
  const bundled = await build({
    stdin: {
      contents: `import "../src/main.tsx";`,
      resolveDir: path.resolve("e2e"),
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    sourcemap: "inline",
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty", ".woff": "empty", ".woff2": "empty" },
  });
  const script = bundled.outputFiles[0]?.text ?? "";
  const server = createServer((request, response) => {
    if (request.url === "/main.js") {
      response.writeHead(200, { "content-type": "text/javascript" });
      response.end(script);
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<!doctype html><html><body><script src='/main.js'></script></body></html>");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(`http://127.0.0.1:${port}/`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.ok(errors.some((message) => /Root element is missing/.test(message)));
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});