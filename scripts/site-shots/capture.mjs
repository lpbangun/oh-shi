/**
 * Takes pictures of company home pages for the site. Free: a browser on GitHub Actions, no paid service.
 * The site says which companies need one, and the job goes on until none is left or the time is over.
 * DOMAINS="a.com b.com" tries these and stores nothing. A site that refuses the browser is recorded
 * and left alone for 21 days. RETAKE names pictures to take again first: the old one stays when the new try fails.
 */
import { close, shrink, take } from "./take.mjs";

const MINUTES = Number(process.env.SHOTS_MINUTES) || 30, WORKERS = 4, BATCH = 60;
const words = (value) => (value || "").split(/\s+/).filter(Boolean);
const named = words(process.env.DOMAINS), again = words(process.env.RETAKE);
const store = named.length ? null : await import("./send.mjs");
const until = Date.now() + MINUTES * 60_000;
const refused = [], seen = new Set();
let taken = 0, lost = 0;

async function run(domains) {
  const queue = [...domains];
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let domain = queue.shift(); domain && Date.now() < until; domain = queue.shift()) {
      const { image, small, why } = await take(domain);
      console.log(image ? `ok   ${domain} ${Math.round(image.length * 0.75 / 1024)}K` : `none ${domain}: ${why}`);
      if (image) taken += 1; else refused.push(`${domain} (${why})`);
      await store?.send(domain, image ?? null, small).catch((error) => { lost += 1; console.error(`not stored ${domain}: ${error.message}`); });
    }
  }));
}

/** Makes the small form of the pictures that have none. It opens our own site only. */
async function makeSmall() {
  let made = 0;
  for (let domains = await missing(); domains.length && Date.now() < until; domains = await missing()) {
    const before = made;
    for (const domain of domains) {
      try {
        const response = await fetch(`${store.base}/site-shots/${domain}.webp`, { signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`status ${response.status}`);
        await store.sendSmall(domain, await shrink(Buffer.from(await response.arrayBuffer())));
        made += 1;
      } catch (error) { console.error(`no small picture ${domain}: ${error.message}`); }
    }
    // None in a whole round: something is wrong, and the next run tries again.
    if (made === before) break;
  }
  if (made) console.log(`${made} small pictures made`);
}
const missing = async () => (await store.api("?small=1&limit=100")).domains;

if (store) await makeSmall().catch((error) => console.error(`small pictures: ${error.message}`));
if (store && again.length) { again.forEach((domain) => seen.add(domain)); await run(again); }
if (named.length) { named.forEach((domain) => seen.add(domain)); await run(named); }
while (store && Date.now() < until && lost < 10) {
  // A company that could not be stored is asked for again: leave it for the next run.
  const next = (await store.api(`?limit=${BATCH + Math.min(lost, 40)}`)).domains.filter((domain) => !seen.has(domain));
  if (!next.length) break;
  next.forEach((domain) => seen.add(domain));
  await run(next);
}
await close();
const result = `${taken} of ${taken + refused.length} pictures taken${store ? "" : ", nothing stored"}. ${refused.length ? `None for: ${refused.join(", ")}` : ""}`;
console.log(process.env.GITHUB_ACTIONS ? `::notice title=Site pictures::${result}` : result);
if (lost || (seen.size >= 5 && !taken)) process.exitCode = 1;
