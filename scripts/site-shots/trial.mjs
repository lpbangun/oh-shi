// Temporary: contact sheets as notices.
import { chromium } from "@playwright/test";
import { close, take } from "./take.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const F = "/tmp/trial.json", part = Number(process.env.PART);
if (!existsSync(F)) {
  const domains = process.env.TRIAL.split(/\s+/).filter(Boolean), got = {}, queue = [...domains];
  await Promise.all([0, 1, 2, 3].map(async () => { for (let d = queue.shift(); d; d = queue.shift()) got[d] = await take(d); }));
  writeFileSync(F, JSON.stringify(domains.map((d) => [d, got[d]])));
}
await close();
const all = JSON.parse(readFileSync(F, "utf8")), fine = all.filter(([, r]) => r.image);
if (part === 0) console.log(`::notice title=result::${fine.length} of ${all.length}. ${all.filter(([, r]) => !r.image).map(([d, r]) => `${d} (${r.why})`).join(", ")}`);
else {
  const b = await chromium.launch(), p = await b.newPage();
  const url = await p.evaluate(async (items) => {
    const c = Object.assign(document.createElement("canvas"), { width: 960, height: 450 }), x = c.getContext("2d");
    x.font = "11px sans-serif"; x.imageSmoothingQuality = "high";
    for (const [n, [d, r]] of items.entries()) { const im = new Image(); im.src = `data:image/webp;base64,${r.image}`; await im.decode(); const l = (n % 4) * 240, t = Math.floor(n / 4) * 150; x.drawImage(im, l, t, 236, 137); x.fillStyle = "#fff"; x.fillRect(l, t + 137, 240, 13); x.fillStyle = "#000"; x.fillText(d, l + 2, t + 147); }
    let q = 0.6, u; do { u = c.toDataURL("image/webp", q); q -= 0.05; } while (u.length > 36000 && q > 0.02);
    return u.split(",")[1];
  }, fine.slice((part - 1) * 12, part * 12));
  for (let i = 0; i < 9; i += 1) console.log(`::notice title=p${part}-${i}::${url.slice(i * 4000, (i + 1) * 4000) || "-"}`);
  await b.close();
}
