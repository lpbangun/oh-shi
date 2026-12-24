import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

// Loads the job ids of the first ohshi.work site, so that its links keep working.
// Safe to run again. OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... tsx scripts/import-old-links.ts
const { OH_SHI_BASE_URL: base, OH_SHI_INGEST_TOKEN: token } = process.env;
if (!base || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
const file = new URL("../data/old-job-links.jsonl.gz", import.meta.url);
const links = gunzipSync(await readFile(file)).toString().split("\n").map((line) => JSON.parse(line));
let saved = 0;
for (let start = 0; start < links.length; start += 500) {
  const response = await fetch(new URL("/api/internal/old-links", base), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ links: links.slice(start, start + 500) }),
  });
  if (!response.ok) throw new Error(`Rows from ${start}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  saved += (await response.json() as { saved: number }).saved;
}
console.log(`Saved ${saved} of ${links.length} old job links.`);
