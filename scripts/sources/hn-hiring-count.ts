/**
 * Read-only count for the owner's decision on Hacker News: how many roles in the newest "Who is
 * hiring?" thread are not on the company's own job board? It uses the official, read-only API, no
 * AI and no paid call. It prints counts and company domains only, never the text or a person.
 *
 *   pnpm exec tsx scripts/sources/hn-hiring-count.ts data/raise-lookup/own-boards-2026-12-26.json
 */
import { readFile } from "node:fs/promises";
import { fetchCanonicalBoard } from "../../lib/ats-adapters";
import { looksLikeRoleTitle } from "../../lib/careers-page-roles";
import { registrableDomain } from "../../lib/domain-registry";
import { locationCountries } from "../../lib/job-normalization";
import { NOT_READ_CHROME_ARGS, withoutNotReadHosts } from "../../lib/not-read-hosts";
import { decodeEntities } from "../../lib/radar/free-check/text";
import { resolveCompany } from "../../lib/sources/registry";
import { makeContext, nodeAdapters, pool } from "./shared";

type Item = { id: number; title?: string; text?: string; kids?: number[]; submitted?: number[]; dead?: boolean; deleted?: boolean };
const api = async <T,>(path: string) => (await fetch(`https://hacker-news.firebaseio.com/v0/${path}.json`, { signal: AbortSignal.timeout(20_000) })).json() as Promise<T>;
const NOT_COMPANY = /^(?:ycombinator|workatastartup|ashbyhq|greenhouse|lever|workable|linkedin|github|google|goo|gem|rippling|notion|twitter|x|youtube|youtu|forms|bit|gmail|medium|wikipedia|techcrunch|bamboohr|breezy|recruitee|smartrecruiters|calendly|airtable|tally|typeform|apple|loom)\.[a-z.]+$/i;
const words = (title: string) => new Set(title.toLowerCase().replace(/\bsr\b/g, "senior").replace(/[^a-z0-9+#]+/g, " ").split(" ").filter((word) => word && !["the", "of", "a", "and", "in", "at", "remote", "full", "time", "senior", "staff", "founding"].includes(word)));
/** Half of the words agree. Generous on purpose, so "not listed" is not counted too often. */
const similar = (a: string, b: string) => { const left = words(a), right = words(b); const both = [...left].filter((word) => right.has(word)).length; return both > 0 && both >= Math.min(left.size, right.size) * 0.5; };

async function main() {
  const ours = new Set((JSON.parse(await readFile(process.argv[2], "utf8")) as Array<{ domain: string }>).map((item) => registrableDomain(item.domain)));
  const user = await api<Item>("user/whoishiring");
  const stories = (await pool(user.submitted!.slice(0, 12), 4, (id) => api<Item>(`item/${id}`))).filter((item) => /who is hiring/i.test(item.title || "")).slice(0, 3);
  const plain = (html: string) => decodeEntities(html.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  const domainsOf = (html: string) => [...new Set([...decodeEntities(html).matchAll(/https?:\/\/([a-z0-9.-]+)|@([a-z0-9-]+\.[a-z.]{2,})/gi)]
    .map((match) => registrableDomain((match[1] || match[2]).toLowerCase())))].filter((domain) => domain && !NOT_COMPANY.test(domain));
  const { adapters, close } = nodeAdapters(process.env, NOT_READ_CHROME_ARGS);
  const free = adapters.filter((adapter) => adapter.tier === "free" && !["yc-jobs", "hn-hiring"].includes(adapter.id));
  const context = { ...makeContext(), fetcher: withoutNotReadHosts() };
  for (const [index, story] of stories.entries()) {
    const posts = (await pool(story.kids || [], 8, (id) => api<Item | null>(`item/${id}`).catch(() => null))).filter((item): item is Item => Boolean(item?.text && !item.dead && !item.deleted));
    const inScope = posts.map((item) => {
      const paragraphs = item.text!.split("<p>");
      const header = plain(paragraphs[0]).split(/\s*[|·•]\s*/);
      const roles = [...new Set([...header.slice(1), ...paragraphs.slice(1).flatMap((part) => plain(part).split(/\s+[-*•]\s+/))].map((part) => part.replace(/^[-*•\s]+/, "").replace(/\s*[-–:(].*$/, "").trim()).filter(looksLikeRoleTitle))].slice(0, 8);
      return { name: header[0].replace(/\(.*$/, "").trim().slice(0, 60), place: header.some((part) => locationCountries(part.slice(0, 80)).size), roles, domains: domainsOf(item.text!), email: /@|\[at\]|\(at\)/i.test(decodeEntities(item.text!)) };
    }).filter((post) => post.place);
    const known = inScope.filter((post) => post.domains.some((domain) => ours.has(domain))).map((post) => post.domains.find((domain) => ours.has(domain)));
    const tally = { title: story.title, topLevelPosts: posts.length, usOrCanada: inScope.length, withDomain: inScope.filter((post) => post.domains.length).length, withRole: inScope.filter((post) => post.roles.length).length, ycCompaniesOfOurs: known };
    console.log(`HN ${JSON.stringify(tally)}`);
    if (index) continue;
    const result = { companies: 0, boardRead: 0, noBoardFound: 0, roles: 0, rolesListed: 0, rolesNotListed: 0, companiesWithUnlistedRole: 0, unlistedWithEmail: 0, rolesWithoutBoard: 0 };
    await pool(inScope.filter((post) => post.domains.length && post.roles.length), 6, async (post) => {
      const domain = post.domains[0]!;
      const found = await resolveCompany({ name: post.name, domain, websiteUrl: `https://${domain}/` }, free, context, "first").catch(() => null);
      result.companies += 1;
      const jobs = found?.board ? await fetchCanonicalBoard(found.board.provider, found.board.boardId, context.fetcher).then((board) => board.jobs, () => null) : null;
      if (!jobs) { result.noBoardFound += 1; result.rolesWithoutBoard += post.roles.length; return; }
      const unlisted = post.roles.filter((role) => !jobs.some((job) => similar(role, job.title)));
      result.boardRead += 1;
      result.roles += post.roles.length;
      result.rolesNotListed += unlisted.length;
      result.rolesListed += post.roles.length - unlisted.length;
      if (unlisted.length) { result.companiesWithUnlistedRole += 1; if (post.email) result.unlistedWithEmail += 1; }
      console.log(`HNROW ${JSON.stringify({ domain, board: `${found!.board!.provider}:${found!.board!.boardId}`, jobs: jobs.length, roles: post.roles.length, notListed: unlisted.length })}`);
    });
    console.log(`HNTEST ${JSON.stringify(result)}`);
  }
  await Promise.race([close(), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  // Gem answers 503 to every request since its first check: print the reason that it gives.
  for (const url of ["https://api.gem.com/job_board/v0/gem/job_posts/", "https://jobs.gem.com/retool"]) {
    const response = await fetch(url, { headers: { "User-Agent": "OH-SHI/1.0 canonical-job-verifier", Accept: "application/json" }, signal: AbortSignal.timeout(20_000) }).catch((error: Error) => error);
    if (response instanceof Error) { console.log(`GEM ${url} ${response.message}`); continue; }
    const headers = Object.fromEntries(["server", "retry-after", "cf-ray", "cf-mitigated", "content-type", "x-cache", "via"].map((name) => [name, response.headers.get(name)]));
    console.log(`GEM ${url} ${response.status} ${JSON.stringify(headers)} ${plain((await response.text()).slice(0, 1_500)).slice(0, 400)}`);
  }
}

main().then(() => process.exit(), (error) => { console.error(error); process.exit(1); });
