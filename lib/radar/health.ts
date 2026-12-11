/**
 * Run health: catch the radar's mistakes and blind spots early.
 *
 * Every run collects its decisions (audit lines) and counters. checkHealth
 * turns them into hard failures (a source or the LLM is broken: the run goes
 * red and GitHub emails the owner) and warnings (quality drifting: shown on the
 * run page). renderReport writes the run page summary: the health table, every
 * positive decision, and a random sample of negatives to hand-check.
 */

export type AuditLine = { task: "x" | "news" | "form_d" | "linkedin"; positive: boolean; text: string };

export type RunCounters = {
  llmConfigured: boolean;
  llmCalls: number;
  llmErrors: Record<string, number>;
  /** Per job: items seen from the source and items kept. */
  sources: Record<string, { seen: number; kept: number; error?: string }>;
  xFailedBatches?: number;
  /** Kept X signals with no country from the model. */
  xUnknownCountry?: number;
  /** Posts the rules dropped that the LLM, asked as a check, calls signals. */
  xRulesMissed?: string[];
  xRecallChecked?: number;
  formDMatched?: number;
  /** The three mistakes the user notices first, listed at the top of the report. */
  raisesShown?: string[];
  raisesRejected?: string[];
  strongLeads?: string[];
  weakLeads?: string[];
  newCompanies?: Array<{ name: string; sources: string[]; flags: string[] }>;
};

export type Health = { failures: string[]; warnings: string[] };

const truncatedReply = /finish=length/;

export function checkHealth(counters: RunCounters): Health {
  const failures: string[] = [];
  const warnings: string[] = [];
  for (const [name, source] of Object.entries(counters.sources)) {
    if (source.error) failures.push(`${name}: ${source.error.slice(0, 160)}`);
    else if (source.seen === 0) failures.push(`${name}: the source returned nothing (blocked, moved or empty)`);
    else if (source.kept === 0) warnings.push(`${name}: ${source.seen} items seen, none kept. Check the filters`);
  }
  const errorCount = Object.values(counters.llmErrors).reduce((sum, count) => sum + count, 0);
  if (counters.llmConfigured && counters.llmCalls + errorCount > 0) {
    const rate = errorCount / (counters.llmCalls + errorCount);
    if (rate > 0.2) failures.push(`LLM: ${errorCount} of ${counters.llmCalls + errorCount} calls failed (${Math.round(rate * 100)}%)`);
    else if (errorCount > 0) warnings.push(`LLM: ${errorCount} failed calls`);
    const truncated = Object.entries(counters.llmErrors).filter(([reason]) => truncatedReply.test(reason)).reduce((sum, [, count]) => sum + count, 0);
    if (truncated) warnings.push(`LLM: ${truncated} replies ran out of tokens before answering (raise LLM_REASONING_MAX_TOKENS)`);
  }
  if (counters.xFailedBatches) warnings.push(`X: ${counters.xFailedBatches} batches fell back to rules (lower precision)`);
  const xKept = counters.sources.x?.kept || 0;
  if (xKept >= 5 && (counters.xUnknownCountry || 0) / xKept > 0.5) {
    warnings.push(`X: ${counters.xUnknownCountry} of ${xKept} kept signals have no country, so the US/Canada filter can't judge them`);
  }
  if (counters.xRulesMissed?.length) {
    warnings.push(`X recall: the rules dropped ${counters.xRulesMissed.length} of ${counters.xRecallChecked} sampled posts that the LLM calls signals (${counters.xRulesMissed.slice(0, 5).join(", ")})`);
  }
  const shown = counters.raisesShown?.length || 0;
  const rejected = counters.raisesRejected?.length || 0;
  if (rejected && rejected / (shown + rejected) > 0.3) warnings.push(`Raises: the second check rejected ${rejected} of ${shown + rejected}, so the first-pass filters are letting junk through`);
  const strong = counters.strongLeads?.length || 0;
  const weak = counters.weakLeads?.length || 0;
  if (weak && weak / (strong + weak) > 0.5) warnings.push(`X hiring: ${weak} of ${strong + weak} leads were weak (operators, recruiters, vague posts) and held back`);
  const flagged = (counters.newCompanies || []).filter((item) => item.flags.length);
  if (flagged.length) warnings.push(`New companies: ${flagged.length} of ${counters.newCompanies!.length} candidates are flagged (fund names, near-duplicates)`);
  const formDKept = counters.sources["form-d"]?.kept || 0;
  if (formDKept >= 5 && counters.formDMatched === 0) warnings.push(`Form D: none of ${formDKept} raises matched a known company (domain resolution gap)`);
  return { failures, warnings };
}

/** Deterministic sample so a rerun shows the same rows. */
function sample<T>(items: T[], count: number, seed: string) {
  let state = [...seed].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 7);
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (state * 1_103_515_245 + 12_345) >>> 0;
    const swap = state % (index + 1);
    [copy[index], copy[swap]] = [copy[swap], copy[index]];
  }
  return copy.slice(0, count);
}

const escapeCell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").slice(0, 240);

export function renderReport(input: { runKey: string; health: Health; counters: RunCounters; audit: AuditLine[]; costUsd: number }) {
  const { health, counters, audit } = input;
  const lines = [`## Radar run ${input.runKey}`, ""];
  lines.push(health.failures.length ? `**${health.failures.length} failure(s)**` : "**Healthy**", "");
  for (const failure of health.failures) lines.push(`- ❌ ${failure}`);
  for (const warning of health.warnings) lines.push(`- ⚠️ ${warning}`);
  lines.push("", "| Source | Seen | Kept |", "|---|---|---|");
  for (const [name, source] of Object.entries(counters.sources)) lines.push(`| ${name} | ${source.seen} | ${source.kept} |`);
  lines.push("", `LLM calls: ${counters.llmCalls}, cost this run: $${input.costUsd.toFixed(4)}`, "");
  // The three mistakes the user notices first come before everything else.
  const list = (title: string, items: string[] | undefined, mark: string, hint: string) => {
    if (!items?.length) return;
    lines.push(`### ${title} (${items.length})`, "", hint, "");
    for (const item of items.slice(0, 80)) lines.push(`- ${mark} ${item.replace(/\s+/g, " ").slice(0, 300)}`);
    lines.push("");
  };
  list("1. Raises going on the board", counters.raisesShown, "✅", "Passed the strict second check. Any wrong one here is a miss to report.");
  list("Raises held back by the second check", counters.raisesRejected, "⛔", "Rejected with a reason. A real raise here is a false rejection.");
  list("2. X hiring leads shown (strong)", counters.strongLeads, "✅", "Named employer posting its own role. A weak lead here is a miss.");
  list("X hiring leads held back (weak)", counters.weakLeads, "⛔", "Operators, recruiters, vague posts. A good lead here is a false rejection.");
  const newCompanies = (counters.newCompanies || []).map((item) => `${item.flags.length ? "⚠️ " : ""}${item.name} [${item.sources.join(", ")}]${item.flags.length ? ` :: ${item.flags.join("; ")}` : ""}`);
  list("3. New companies from raises", newCompanies.sort((a, b) => Number(b.startsWith("⚠️")) - Number(a.startsWith("⚠️"))), "•", "Raises with no company we track yet. Flags mark likely funds and duplicates.");
  for (const task of ["x", "news", "form_d", "linkedin"] as const) {
    const rows = audit.filter((line) => line.task === task);
    if (!rows.length) continue;
    const positives = rows.filter((line) => line.positive).slice(0, 60);
    const negatives = sample(rows.filter((line) => !line.positive), 10, input.runKey + task);
    lines.push(`### ${task}: ${positives.length} kept, ${rows.length - positives.length} dropped`, "", "Check each kept row, and the sampled drops for misses.", "", "| | Decision |", "|---|---|");
    for (const line of positives) lines.push(`| ✅ | ${escapeCell(line.text)} |`);
    for (const line of negatives) lines.push(`| · | ${escapeCell(line.text)} |`);
    lines.push("");
  }
  return lines.join("\n");
}
