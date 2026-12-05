import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("out-test", { recursive: true });
await build({
  entryPoints: ["shared/protocol.test.ts", "electron/sip-transport-bridge.test.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: "out-test",
  sourcemap: "inline",
  packages: "external",
  external: ["electron"],
});

const child = spawn(
  process.execPath,
  ["--test", "out-test/shared/protocol.test.js", "out-test/electron/sip-transport-bridge.test.js"],
  { stdio: "inherit" },
);
const code = await new Promise((resolve) => child.on("exit", resolve));
process.exit(code ?? 1);
