/**
 * One-time count for the owner's decision on Hacker News: reads the last three
 * "Who is hiring?" threads and the official list of job ads of YC companies through the official,
 * read-only API. It prints counts and company domains only, never the text or a person.
 *
 *   pnpm exec tsx scripts/sources/hn-hiring-count.ts data/raise-lookup/own-boards-2026-12-26.json
 */
import { readFile } from "node:fs/promises";
import { registrableDomain } from "../../lib/domain-registry";
import { locationCountries } from "../../lib/job-normalization";
import { decodeEntities } from "../../lib/radar/free-check/text";
import { pool } from "./shared";

type Item = { id: number; title?: string; text?: string; url?: string; kids?: number[]; submitted?: number[]; dead?: boolean; deleted?: boolean; time?: number };
const api = async <T,>(path: string) => (await fetch(`https://hacker-news.firebaseio.com/v0/${path}.json`, { signal: AbortSignal.timeout(20_000) })).json() as Promise<T>;
const NOT_COMPANY = /(?:ycombinator|workatastartup|ashbyhq|greenhouse|lever|workable|linkedin|github|google|gem|rippling|notion|twitter|x|youtube|forms|bit)\.(?:com|io|co|site|gle|ly|be|so)$/i;

async function main() {
  const ours = new Set((JSON.parse(await readFile(process.argv[2], "utf8")) as Array<{ domain: string }>).map((item) => registrableDomain(item.domain)));
  const domainsOf = (html: string) => [...new Set([...decodeEntities(html).matchAll(/https?:\/\/([a-z0-9.-]+)|@([a-z0-9-]+\.[a-z.]{2,})/gi)].map((match) => registrableDomain((match[1] || match[2]).toLowerCase())))].filter((domain) => domain && !NOT_COMPANY.test(domain));
  const user = await api<Item>("user/whoishiring");
  const stories = (await pool(user.submitted!.slice(0, 12), 4, (id) => api<Item>(`item/${id}`))).filter((item) => /who is hiring/i.test(item.title || "")).slice(0, 3);
  for (const story of stories) {
    const posts = (await pool(story.kids || [], 8, (id) => api<Item | null>(`item/${id}`).catch(() => null))).filter((item): item is Item => Boolean(item?.text && !item.dead && !item.deleted));
    const header = (item: Item) => decodeEntities(item.text!.split("<p>")[0].replace(/<[^>]+>/g, " "));
    const northAmerica = posts.filter((item) => header(item).split(/[|·•]/).some((part) => locationCountries(part.trim().slice(0, 80)).size));
    const email = posts.filter((item) => /@|\[at\]|\(at\)/i.test(decodeEntities(item.text!)));
    const matched = [...new Set(posts.flatMap((item) => domainsOf(item.text!)))].filter((domain) => ours.has(domain));
    console.log(`HN ${JSON.stringify({ title: story.title, topLevelPosts: posts.length, statesUsOrCanadaPlace: northAmerica.length, withEmail: email.length, ycCompaniesWithoutOwnFeed: matched })}`);
  }
  const ids = await api<number[]>("jobstories");
  const ads = (await pool(ids, 8, (id) => api<Item | null>(`item/${id}`).catch(() => null))).filter((item): item is Item => Boolean(item));
  const hosts: Record<string, number> = {};
  for (const ad of ads) { const host = ad.url ? new URL(ad.url).hostname.replace(/^www\./, "") : "text on Hacker News"; hosts[host] = (hosts[host] || 0) + 1; }
  console.log(`HNJOBS ${JSON.stringify({ ads: ads.length, last30Days: ads.filter((ad) => (ad.time || 0) * 1000 > Date.now() - 30 * 86_400_000).length, hosts })}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
