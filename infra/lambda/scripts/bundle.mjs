import { mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const distUrl = new URL("../dist/", import.meta.url);
await mkdir(distUrl, { recursive: true });

await build({
  entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: new URL("index.js", distUrl).pathname,
  external: ["@aws-sdk/*"],
  legalComments: "none",
  logLevel: "info",
});

await writeFile(
  new URL("package.json", distUrl),
  `${JSON.stringify({ private: true, type: "commonjs" })}\n`,
);
