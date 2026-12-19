import { build } from "esbuild";
import { spawn } from "node:child_process";
import { globSync, mkdirSync } from "node:fs";

const entryPoints = globSync(["shared/**/*.test.ts", "electron/**/*.test.ts", "src/**/*.test.ts"]);
mkdirSync("out-test", { recursive: true });
await build({
  entryPoints,
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: "out-test",
  sourcemap: "inline",
  packages: "external",
  external: ["electron"],
});

const outputs = entryPoints.map((file) => `out-test/${file.replace(/\.ts$/, ".js")}`);
const child = spawn(process.execPath, ["--test", ...outputs], { stdio: "inherit" });
const code = await new Promise((resolve) => child.on("exit", resolve));
process.exit(code ?? 1);
