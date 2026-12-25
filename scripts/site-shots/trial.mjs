// Temporary: contact sheets of captures and preview images, as notices.
import { chromium } from "@playwright/test";
import { close, encode, take } from "./take.mjs";
const domains = process.env.TRIAL.split(/\s+/).filter(Boolean), mode = process.env.MODE;
async function preview(domain) {
  try {
    const headers = { "User-Agent": "OH-SHI-Site-Shots/1.0", Accept: "text/html" };
    const page = await fetch(`https://${domain}/`, { headers, signal: AbortSignal.timeout(15000) });
    if (!page.ok) return { why: `page ${page.status}` };
    const html = await page.text();
    const tag = (html.match(/<meta[^>]+>/gi) ?? []).find((m) => /(?:property|name)=["']?og:image["'\s>]/i.test(m));
    const src = tag?.match(/content=["']([^"']+)["']/i)?.[1];
    if (!src) return { why: "no tag" };
    const r = await fetch(new URL(src.replace(/&amp;/g, "&"), page.url), { headers: { "User-Agent": headers["User-Agent"] }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { why: `image ${r.status}` };
    const out = await encode(Buffer.from(await r.arrayBuffer()).toString("base64"), r.headers.get("content-type").split(";")[0]);
    return { image: out.url.split(",")[1], why: `${out.width}x${out.height}` };
  } catch (e) { return { why: String(e.message).split("\n")[0].slice(0, 60) }; }
}
const got = new Map(), queue = [...domains], from = Date.now();
await Promise.all([0, 1, 2, 3].map(async () => { for (let d = queue.shift(); d; d = queue.shift()) got.set(d, await (mode === "og" ? preview(d) : take(d))); }));
const list = domains.map((d) => [d, got.get(d)]), fine = list.filter(([, r]) => r.image);
console.log(`::notice title=${mode}::${fine.length} of ${domains.length} in ${Math.round((Date.now() - from) / 1000)}s. none: ${list.filter(([, r]) => !r.image).map(([d, r]) => `${d} (${r.why})`).join(", ")}`);
const b = await chromium.launch(), p = await b.newPage();
for (let i = 0; i < fine.length; i += 12) {
  const url = await p.evaluate(async (items) => {
    const c = Object.assign(document.createElement("canvas"), { width: 960, height: 420 }), x = c.getContext("2d");
    x.font = "12px sans-serif";
    for (const [n, [d, image]] of items.entries()) { const im = new Image(); im.src = `data:image/webp;base64,${image}`; await im.decode(); const l = (n % 4) * 240, t = Math.floor(n / 4) * 140; x.drawImage(im, l, t, 208, 126); x.fillStyle = "#fff"; x.fillRect(l, t + 126, 240, 14); x.fillStyle = "#000"; x.fillText(d, l + 2, t + 137); }
    let q = 0.6, u; do { u = c.toDataURL("image/webp", q); q -= 0.1; } while (u.length > 60000 && q > 0.05);
    return u;
  }, fine.slice(i, i + 12).map(([d, r]) => [d, r.image]));
  console.log(`::notice title=${mode}-sheet-${i / 12}::${url.split(",")[1]}`);
}
await b.close(); await close();
