/** After a deploy: opens three pictures that the home page shows. Fails when there is none, or when one does not open. */
const RETRY_WAIT_MS = 10_000;
const agent = { headers: { "User-Agent": "OH-SHI-Site-Shots/1.0" }, signal: AbortSignal.timeout(60_000) };
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One fetch. A 503 (the database is busy) is tried once more after a wait; a 404 is an answer at once. */
export async function fetchWithRetry(url, get = fetch, waitMs = RETRY_WAIT_MS, sleep = defaultSleep) {
  const first = await get(url, agent);
  if (first.status !== 503) return { response: first, retried: false };
  console.log(`wait 503 for ${url}; trying again in ${Math.round(waitMs / 1000)} s`);
  await sleep(waitMs);
  return { response: await get(url, agent), retried: true };
}

/** One picture and its size. */
export async function openPicture(url, get = fetch, waitMs = RETRY_WAIT_MS, sleep = defaultSleep) {
  const { response, retried } = await fetchWithRetry(url, get, waitMs, sleep);
  const size = (await response.arrayBuffer()).byteLength;
  return { response, size, retried };
}

async function main() {
  const base = (process.argv[2] || process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
  if (!base) throw new Error("Name the site: node scripts/site-shots/check.mjs https://…");
  const page = await (await fetchWithRetry(`${base}/`)).response.text();
  const paths = [...new Set(page.match(/\/site-shots\/[a-z0-9.-]+\.webp/g) ?? [])];
  let bad = paths.length ? 0 : 1;
  console.log(`${paths.length} pictures on the home page`);
  for (const path of paths.slice(0, 3)) {
    const { response, size, retried } = await openPicture(base + path);
    const ok = response.ok && response.headers.get("content-type")?.startsWith("image/") && size > 1_000;
    console.log(`${ok ? "ok  " : "FAIL"} ${response.status} ${size} bytes ${path}${retried ? " (second try)" : ""}`);
    if (!ok) bad += 1;
  }
  process.exitCode = bad ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
