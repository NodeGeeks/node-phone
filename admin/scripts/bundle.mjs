import { cp, mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const distUrl = new URL("../lambda/dist/", import.meta.url);
await mkdir(distUrl, { recursive: true });

await build({
  entryPoints: [new URL("../lambda/src/index.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: new URL("index.js", distUrl).pathname,
  external: ["@aws-sdk/*"],
  legalComments: "none",
  logLevel: "info",
});

await cp(new URL("../web/", import.meta.url), new URL("web/", distUrl), { recursive: true });
await writeFile(new URL("package.json", distUrl), `${JSON.stringify({ private: true, type: "commonjs" })}\n`);
