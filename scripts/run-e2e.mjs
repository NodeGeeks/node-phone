import { build } from "esbuild";
import { spawn } from "node:child_process";
import { globSync, mkdirSync } from "node:fs";

const entryPoints = globSync(["e2e/**/*.e2e.ts", "e2e/**/*.test.ts"]);
mkdirSync("out-e2e", { recursive: true });
await build({
  entryPoints,
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: "out-e2e",
  sourcemap: "inline",
  packages: "external",
  external: ["electron", "playwright", "@playwright/test", "ws"],
  outbase: "e2e",
});

const outputs = entryPoints.map((file) => `out-e2e/${file.replace(/^e2e\//, "").replace(/\.ts$/, ".js")}`);
const child = spawn(process.execPath, ["--test", "--test-timeout=180000", ...outputs], {
  stdio: "inherit",
  env: process.env,
});
const code = await new Promise((resolve) => child.on("exit", resolve));
process.exit(code ?? 1);
