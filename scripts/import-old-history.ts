import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

// Loads what the first ohshi.work site saw (lib/old-history.ts).
// OH_SHI_BASE_URL=... OH_SHI_INGEST_TOKEN=... tsx scripts/import-old-history.ts check|import|undo
const { OH_SHI_BASE_URL: base, OH_SHI_INGEST_TOKEN: token } = process.env;
const mode = process.argv[2];
if (!base || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");
if (!["check", "import", "undo"].includes(mode)) throw new Error("Say check, import or undo.");

async function send(body: object) {
  const response = await fetch(new URL("/api/internal/old-history", base), {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ mode, ...body }),
  });
  if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 200)}`);
  return await response.json() as Record<string, number>;
}

const total: Record<string, number> = {};
const add = (counts: Record<string, number>) => {
  for (const [key, value] of Object.entries(counts)) total[key] = (total[key] || 0) + value;
};
if (mode === "undo") add(await send({}));
else {
  const file = new URL("../data/old-job-history.jsonl.gz", import.meta.url);
  const rows = gunzipSync(await readFile(file)).toString().split("\n").map((line) => JSON.parse(line));
  for (let start = 0; start < rows.length; start += 500) add(await send({ rows: rows.slice(start, start + 500) }));
}
console.log(mode, total);
