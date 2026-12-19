import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { CoverageReport } from "monocart-coverage-reports";

const coverageDir = path.resolve("coverage");
const rawDir = path.resolve(".coverage-raw");
rmSync(coverageDir, { recursive: true, force: true });
rmSync(rawDir, { recursive: true, force: true });
mkdirSync(path.join(rawDir, "unit"), { recursive: true });
mkdirSync(path.join(rawDir, "e2e-node"), { recursive: true });
mkdirSync(path.join(rawDir, "electron-main"), { recursive: true });
mkdirSync(path.join(rawDir, "renderer"), { recursive: true });

await run("npm", ["run", "build"]);
await run(process.execPath, ["scripts/run-unit-tests.mjs"], {
  NODE_V8_COVERAGE: path.join(rawDir, "unit"),
});
await run(process.execPath, ["scripts/with-session-bus.mjs", process.execPath, "scripts/run-e2e.mjs"], {
  NODE_V8_COVERAGE: path.join(rawDir, "e2e-node"),
  NODEPHONE_COVERAGE_DIR: rawDir,
});

const report = new CoverageReport({
  name: "NodePhone coverage",
  outputDir: coverageDir,
  reports: ["console-summary", "console-details", "v8", "json-summary", "lcovonly"],
  cleanCache: true,
  entryFilter: (entry) => {
    const url = String(entry.url ?? "");
    return !url.includes("node_modules") && !url.includes("/scripts/");
  },
  sourceFilter: applicationSource,
  all: {
    dir: ["./src", "./electron", "./shared"],
    filter: applicationSource,
  },
});

await report.addFromDir(path.join(rawDir, "unit"));
await report.addFromDir(path.join(rawDir, "e2e-node"));
await report.addFromDir(path.join(rawDir, "electron-main"));
for (const file of jsonFiles(path.join(rawDir, "renderer"))) {
  await report.add(JSON.parse(readFileSync(file, "utf8")));
}

const results = await report.generate();
const lines = results?.summary?.lines?.pct ?? results?.summary?.statements?.pct;
if (typeof lines !== "number") {
  console.error("Coverage summary did not include a line percentage.");
  process.exit(1);
}
console.log(`Line coverage: ${lines}%`);
if (lines < 70) process.exit(1);

function applicationSource(sourcePath) {
  const normalized = sourcePath.replaceAll("\\", "/");
  if (normalized.includes("node_modules")) return false;
  if (normalized.endsWith(".test.ts") || normalized.endsWith(".d.ts")) return false;
  if (normalized.includes("/e2e/") || normalized.startsWith("e2e/")) return false;
  if (normalized.includes("/scripts/") || normalized.startsWith("scripts/")) return false;
  if (normalized.includes("/src/types/") || normalized.startsWith("src/types/")) return false;
  if (normalized.endsWith("shared/desktop-api.ts")) return false;
  if (!/\.(ts|tsx)$/.test(normalized)) return false;
  return (
    normalized.includes("/src/") ||
    normalized.startsWith("src/") ||
    normalized.includes("/electron/") ||
    normalized.startsWith("electron/") ||
    normalized.includes("/shared/") ||
    normalized.startsWith("shared/")
  );
}

function jsonFiles(dir) {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

function run(command, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      env: { ...process.env, ...extraEnv },
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`));
    });
  });
}
