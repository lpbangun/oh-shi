/** After a deploy: opens three pictures that the home page shows. Fails when there is none, or when one does not open. */
const base = (process.argv[2] || process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
if (!base) throw new Error("Name the site: node scripts/site-shots/check.mjs https://…");
const agent = { headers: { "User-Agent": "OH-SHI-Site-Shots/1.0" }, signal: AbortSignal.timeout(60_000) };

const page = await (await fetch(`${base}/`, agent)).text();
const paths = [...new Set(page.match(/\/site-shots\/[a-z0-9.-]+\.webp/g) ?? [])];
let bad = paths.length ? 0 : 1;
console.log(`${paths.length} pictures on the home page`);
for (const path of paths.slice(0, 3)) {
  const response = await fetch(base + path, agent), size = (await response.arrayBuffer()).byteLength;
  const ok = response.ok && response.headers.get("content-type")?.startsWith("image/") && size > 1_000;
  console.log(`${ok ? "ok  " : "FAIL"} ${response.status} ${size} bytes ${path}`);
  if (!ok) bad += 1;
}
process.exitCode = bad ? 1 : 0;
