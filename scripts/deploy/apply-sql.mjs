#!/usr/bin/env node
/**
 * Runs each new SQL file on the live D1 database once, in name order, before the
 * new code goes live. Deploys do not migrate D1 by themselves (rollback on 23 Dec
 * 2026: "no such column"), and the owner's laptop is not always on.
 *
 * Files: drizzle/*.sql (schema) and scripts/sql/once/*.sql (one-time data fixes;
 * a fix goes in only through a pull request that the owner merges and that names it).
 * The table ohshi_applied_sql records each file that ran. The files that ran by
 * hand before this table existed are in scripts/deploy/applied-before-ledger.txt.
 *
 * Usage: node scripts/deploy/apply-sql.mjs [--dry-run]
 * Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, D1_DATABASE (default ohshi-db).
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const database = process.env.D1_DATABASE || "ohshi-db";
const dry = process.argv.includes("--dry-run");

/** The files to run now: every SQL file not run before, schema first, in name order. */
export function pendingFiles(available, applied) {
  const done = new Set(applied.map((name) => name.trim()).filter(Boolean));
  const schema = available.filter((file) => file.startsWith("drizzle/")).sort();
  const fixes = available.filter((file) => file.startsWith("scripts/sql/once/")).sort();
  return [...schema, ...fixes].filter((file) => !done.has(file));
}

/**
 * A schema file must only add (tables, columns, indexes; dropping an index is fine): then the code before it
 * still works, and a rollback of the code after a failed check is safe.
 */
export function notAdditive(sql) {
  const code = sql.replace(/--.*$/gm, "");
  return /\b(DROP\s+(TABLE|COLUMN|VIEW|TRIGGER)|RENAME\s+(TO|COLUMN))\b/i.test(code);
}

function d1(args) {
  return execFileSync("pnpm", ["exec", "wrangler", "d1", "execute", database, "--remote", "--json", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

const sqlName = (name) => `'${name.replace(/'/g, "''")}'`;

async function main() {
  d1(["--command", "CREATE TABLE IF NOT EXISTS ohshi_applied_sql (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)"]);
  const rows = JSON.parse(d1(["--command", "SELECT name FROM ohshi_applied_sql"]))[0]?.results || [];
  let applied = rows.map((row) => row.name);
  if (!applied.length) {
    // First run: record the files that ran by hand before this table existed.
    const before = readFileSync("scripts/deploy/applied-before-ledger.txt", "utf8").split("\n").map((line) => line.trim()).filter(Boolean);
    const values = before.map((name) => `(${sqlName(name)}, 'before-ledger')`).join(", ");
    if (!dry) d1(["--command", `INSERT OR IGNORE INTO ohshi_applied_sql (name, applied_at) VALUES ${values}`]);
    applied = before;
    console.log(`Recorded ${before.length} files that ran before the ledger.`);
  }
  const available = [
    ...readdirSync("drizzle").filter((file) => file.endsWith(".sql")).map((file) => `drizzle/${file}`),
    ...readdirSync("scripts/sql/once").filter((file) => file.endsWith(".sql")).map((file) => `scripts/sql/once/${file}`),
  ];
  const pending = pendingFiles(available, applied);
  if (!pending.length) { console.log("No new SQL file."); return; }
  // Check every file before the first one runs.
  const risky = pending.filter((file) => file.startsWith("drizzle/") && notAdditive(readFileSync(file, "utf8")));
  if (risky.length) throw new Error(`Not additive (drop or rename), so a rollback would break: ${risky.join(", ")}. Deploy this one by hand.`);
  for (const file of pending) {
    console.log(`${dry ? "Would run" : "Running"} ${file}.`);
    if (dry) continue;
    // One file at a time; a failure stops here, before the new code goes live.
    console.log(d1(["--file", file]).slice(0, 2000));
    d1(["--command", `INSERT INTO ohshi_applied_sql (name, applied_at) VALUES (${sqlName(file)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`]);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
