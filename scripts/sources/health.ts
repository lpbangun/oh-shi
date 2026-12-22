/**
 * Source health check: is every way we find and read job boards still working?
 *
 *   pnpm exec tsx scripts/sources/health.ts
 *
 * Feeds: each ATS parser must read at least one known board (FEED_CANARIES).
 * Finders: each registry adapter must still find a board for one canary
 * company. Dynamic canaries (a hiring YC company, a board linked in the latest
 * HN hiring thread) are added at run time so a stale static list alone does not
 * turn the check red.
 *
 * Exit code 1 when a core feed or a free finder is broken. Provisional feeds
 * (new parsers not yet confirmed against a live board) only warn.
 * Paid finders are skipped unless SOURCE_PAID=1.
 */
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import type { AtsProvider } from "../../lib/source-registry";
import { FEED_CANARIES } from "../../lib/sources/canaries";
import { checkAdapterHealth, type CompanyIdentity } from "../../lib/sources/registry";
import { loadYcDirectory, makeContext, nodeAdapters, summary, writeReport, ycIdentity } from "./shared";

const CORE_FEEDS = new Set(["greenhouse", "lever", "ashby", "workable", "yc"]);

async function feedHealth() {
  const rows: Array<{ provider: string; ok: boolean; detail: string; core: boolean }> = [];
  for (const [provider, boards] of Object.entries(FEED_CANARIES)) {
    const tried: string[] = [];
    let ok = false;
    for (const board of boards) {
      try {
        const result = await fetchCanonicalBoard(provider as AtsProvider, board);
        tried.push(`${board}: ${result.jobs.length} US jobs`);
        // A readable, complete payload proves the parser; zero US jobs is still a pass.
        ok = true;
        if (result.jobs.length) break;
      } catch (error) {
        tried.push(`${board}: ${(error as Error).message.slice(0, 90)}`);
      }
    }
    rows.push({ provider, ok, detail: tried.join(" | "), core: CORE_FEEDS.has(provider) });
  }
  return rows;
}

async function dynamicCanaries(): Promise<Record<string, CompanyIdentity[]>> {
  const extra: Record<string, CompanyIdentity[]> = { "yc-jobs": [], "hn-hiring": [] };
  try {
    const yc = await loadYcDirectory();
    extra["yc-jobs"] = yc.filter((company) => company.isHiring && (company.status || "").toLowerCase() === "active")
      .slice(-40).map(ycIdentity).filter((item): item is CompanyIdentity => Boolean(item)).slice(0, 8);
  } catch (error) {
    console.warn(`yc-oss unavailable: ${(error as Error).message}`);
  }
  try {
    const story = await fetch("https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&query=%22who%20is%20hiring%22&hitsPerPage=1")
      .then((response) => response.json()) as { hits?: Array<{ objectID: string }> };
    const id = story.hits?.[0]?.objectID;
    if (id) {
      const comments = await fetch(`https://hn.algolia.com/api/v1/search?tags=comment,story_${id}&query=ashbyhq&hitsPerPage=20`)
        .then((response) => response.json()) as { hits?: Array<{ comment_text?: string }> };
      for (const hit of comments.hits || []) {
        const text = (hit.comment_text || "").replace(/&#x2F;/g, "/");
        const board = text.match(/jobs\.ashbyhq\.com\/([a-z0-9-]+)/i)?.[1];
        const site = text.match(/https?:\/\/(?:www\.)?([a-z0-9-]+\.(?:com|ai|io|dev|co|app))(?:[/"<\s])/i)?.[1];
        if (board && site && site.split(".")[0].toLowerCase().includes(board.toLowerCase().slice(0, 4))) {
          extra["hn-hiring"].push({ name: board, domain: site.toLowerCase(), websiteUrl: `https://${site.toLowerCase()}/` });
        }
        if (extra["hn-hiring"].length >= 5) break;
      }
    }
  } catch (error) {
    console.warn(`hn dynamic canary unavailable: ${(error as Error).message}`);
  }
  return extra;
}

async function main() {
  const feeds = await feedHealth();
  const extra = await dynamicCanaries();
  const { adapters, close } = nodeAdapters();
  const context = makeContext();
  const finders = [];
  try {
    for (const adapter of adapters) {
      const withDynamic = { ...adapter, canaries: [...adapter.canaries, ...(extra[adapter.id] || [])] };
      finders.push({ tier: adapter.tier, label: adapter.label, ...(await checkAdapterHealth(withDynamic, context)) });
    }
  } finally {
    await close();
  }

  const lines = ["## Source health", "", "### Feeds (parsers)", "", "| feed | ok | detail |", "|---|---|---|"];
  for (const row of feeds) lines.push(`| ${row.provider}${row.core ? "" : " (provisional)"} | ${row.ok ? "yes" : "**NO**"} | ${row.detail.replace(/\|/g, "/")} |`);
  lines.push("", "### Finders (registry adapters)", "", "| adapter | tier | ok | canaries tried |", "|---|---|---|---|");
  for (const row of finders) {
    lines.push(`| ${row.adapter} | ${row.tier} | ${row.ok ? "yes" : "**NO**"} | ${row.tried.map((item) => `${item.canary}: ${item.detail} (${item.ms} ms)`).join("<br>").replace(/\|/g, "/")} |`);
  }
  lines.push("", `Paid spend this run: $${context.spend.usd.toFixed(5)}`);
  summary(lines.join("\n"));
  writeReport("artifacts/sources/health.json", JSON.stringify({ at: new Date().toISOString(), feeds, finders, spendUsd: context.spend.usd }, null, 2));

  const broken = [
    ...feeds.filter((row) => row.core && !row.ok).map((row) => `feed ${row.provider}`),
    ...finders.filter((row) => row.tier === "free" && !row.ok).map((row) => `finder ${row.adapter}`),
  ];
  if (broken.length) {
    console.error(`BROKEN: ${broken.join(", ")}`);
    process.exit(1);
  }
}

// Exit explicitly: a leftover browser process or socket must not hold the job open.
main().then(() => process.exit(process.exitCode ?? 0), (error) => { console.error(error); process.exit(1); });
