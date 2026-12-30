#!/usr/bin/env node
/**
 * One command that checks everything: lint, typecheck, evals and build at the
 * same time, one result line for each, and the failing lines when one fails.
 *
 *   pnpm check                 under a minute
 *   pnpm check --e2e           also the browser tests, after the others
 *   pnpm check --only=eval     one step (lint, typecheck, eval, build, e2e)
 *
 * The full output of each step is in .check/<step>.log. It changes no data and makes no paid call.
 */
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const steps = ["lint", "typecheck", "eval", "build"];
const only = args.find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
const unknown = [...args.filter((arg) => arg !== "--e2e" && !arg.startsWith("--only=")), ...(only || []).filter((step) => ![...steps, "e2e"].includes(step))];
if (unknown.length) {
  console.error(`Unknown: ${unknown.join(", ")}. Use --e2e or --only=${steps.join(",")},e2e.`);
  process.exit(2);
}
if (!existsSync("node_modules")) {
  console.error("No node_modules. Run: pnpm install --frozen-lockfile");
  process.exit(2);
}
mkdirSync(".check", { recursive: true });

/** The lines that tell what broke, not the whole log. */
function failingLines(step, text) {
  const lines = text.split("\n");
  if (step === "eval") {
    const found = lines.flatMap((line, index) => /^\s*not ok /.test(line)
      ? [line, ...lines.slice(index + 1, index + 40).filter((next) => /^\s+(error|location):|^\s+[+-] /.test(next)).slice(0, 8)] : []);
    // A file that fails while it loads tells why only in a comment line.
    if (found.length) return [...lines.filter((line) => /^# (\w*Error)\b/.test(line)).slice(0, 10), ...found].slice(0, 60);
  }
  if (step === "typecheck") return lines.filter((line) => /error TS/.test(line)).slice(0, 40);
  return lines.filter((line) => line.trim()).slice(-40);
}

function summary(step, text) {
  if (step === "eval") return `${text.match(/^# pass (\d+)/m)?.[1] ?? "?"} of ${text.match(/^# tests (\d+)/m)?.[1] ?? "?"} passed`;
  if (step === "lint") return text.match(/\d+ problems? \(.*\)/)?.[0] ?? "clean";
  if (step === "e2e") return (text.match(/^\s+\d+ (passed|failed|skipped|flaky).*$/gm) || []).map((line) => line.trim()).join(", ");
  return "";
}

function run(step) {
  const started = Date.now();
  const log = `.check/${step}.log`;
  return new Promise((resolve) => {
    const child = spawn("pnpm", ["run", step], { env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" } });
    const file = createWriteStream(log);
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    child.on("error", (error) => file.end(String(error)));
    child.on("close", (code) => file.end(() => {
      const text = readFileSync(log, "utf8");
      console.log(`${code === 0 ? "PASS" : "FAIL"}  ${step.padEnd(9)} ${String(Math.round((Date.now() - started) / 1000)).padStart(3)}s  ${summary(step, text)}`);
      if (code !== 0) console.log(`${failingLines(step, text).map((line) => `      ${line}`).join("\n")}\n      Full output: ${log}`);
      resolve(code === 0);
    }));
  });
}

const chosen = only || steps;
const results = await Promise.all(chosen.filter((step) => step !== "e2e").map(run));
// The browser tests start a dev server, so they run alone.
if (args.includes("--e2e") || chosen.includes("e2e")) results.push(await run("e2e"));
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `${failed} of ${results.length} checks failed.` : `All ${results.length} checks passed.`);
process.exit(failed ? 1 : 0);
