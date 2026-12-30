import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testFile = process.argv[2];
if (!testFile) {
  throw new Error("Usage: node scripts/run-evals.mjs <test-file>");
}

const environment = { ...process.env };
const hasMountedWindowsTemp = [environment.TMPDIR, environment.TMP, environment.TEMP].some(
  (value) => value?.startsWith("/mnt/")
);
if (process.platform === "linux" && hasMountedWindowsTemp) {
  environment.TMPDIR = "/tmp";
  environment.TMP = "/tmp";
  environment.TEMP = "/tmp";
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const suiteFile = path.join(root, "evals", "run.ts");

/** The test files that evals/run.ts imports. Anything else in that file is an error, so no file is skipped in silence. */
function suiteFiles(file) {
  const source = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, "")).replace(/\/\/.*$/gm, "");
  const directory = path.dirname(file);
  const files = [];
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^import\s+(["'])([^"']+)\1\s*;?$/.exec(line);
    if (!match) {
      throw new Error(`${file}:${index + 1}: not a plain test import: ${line}`);
    }
    const specifier = match[2];
    const candidate = path.resolve(directory, specifier);
    const target = existsSync(candidate) && statSync(candidate).isFile()
      ? candidate
      : existsSync(`${candidate}.ts`) && statSync(`${candidate}.ts`).isFile()
        ? `${candidate}.ts`
        : null;
    if (!target) {
      throw new Error(`${file}:${index + 1}: listed test file does not exist: ${specifier}`);
    }
    if (!target.endsWith(".test.ts")) {
      throw new Error(`${file}:${index + 1}: not a test file: ${specifier}`);
    }
    files.push(path.relative(process.cwd(), target));
  }
  if (!files.length) throw new Error(`${file}: no test files imported`);
  return [...new Set(files)];
}

const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");
const isSuite = path.resolve(testFile) === suiteFile;
// Each file of the suite gets its own process, several at a time. The output is TAP when a program reads it (scripts/check.mjs).
const args = [
  tsxCli, "--test",
  ...(process.stdout.isTTY ? [] : ["--test-reporter=tap"]),
  ...(isSuite ? [`--test-concurrency=${Math.min(8, availableParallelism())}`, ...suiteFiles(suiteFile)] : [testFile]),
];
const result = spawnSync(process.execPath, args, {
  env: environment,
  stdio: "inherit",
});

if (result.error) throw result.error;
process.exit(result.status ?? 1);
