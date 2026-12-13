import { PAID_ROUTE } from "./ledger";
import type { FreeCheckConfig, FreeCheckResult } from "./run";

const cell = (value: string) => value.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 220);

export function renderFreeCheckReport(result: FreeCheckResult, config: FreeCheckConfig, driver: string, runKey: string) {
  const lines = [`## Free check (${driver} driver)`, "", `Run \`${runKey}\`. Rates cover the last 7 days plus this run; below ${Math.round(config.minReliability * 100)}% over ${config.minAttempts}+ attempts recommends the paid route (never enabled automatically).`, "",
    "| Method | Attempts | Answered | Blocked | Errors | Answered rate | |", "|---|---|---|---|---|---|---|"];
  for (const row of result.reliability) {
    lines.push(`| ${row.method} | ${row.attempts} | ${row.answered} | ${row.blocked} | ${row.errors} | ${row.rate === null ? "n/a" : `${Math.round(row.rate * 100)}%`} | ${row.recommendPaid ? `paid fallback recommended: ${PAID_ROUTE[row.method] || "paid route"}` : ""} |`);
  }
  if (!result.reliability.length) lines.push("| (nothing attempted) | 0 | 0 | 0 | 0 | n/a | |");
  lines.push("", `Outcomes: ${Object.entries(result.counts).map(([key, value]) => `${key}=${value}`).join(", ") || "none"}`);
  if (result.raiseLines.length) {
    lines.push("", "### Raise confirmation", "", "| Raise | Result | By | Receipt | Detail |", "|---|---|---|---|---|");
    for (const line of result.raiseLines) lines.push(`| ${cell(line.raise)} | ${line.status}${line.paid ? " (paid)" : ""} | ${line.by || ""} | ${line.receipt || ""} | ${cell(line.detail)} |`);
  }
  if (result.headcountLines.length) {
    lines.push("", "### LinkedIn headcount", "", "| Company | Result | Detail |", "|---|---|---|");
    for (const line of result.headcountLines) lines.push(`| ${line.company} | ${line.result}${line.paid ? " (paid)" : ""} | ${cell(line.detail)} |`);
  }
  return `${lines.join("\n")}\n`;
}
