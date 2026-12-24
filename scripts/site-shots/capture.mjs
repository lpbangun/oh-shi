/**
 * Takes pictures of company home pages for the site. Free: a browser on GitHub Actions, no paid service.
 * The site says which companies need one; DOMAINS="a.com b.com" tries these and stores nothing. A site that refuses the browser is recorded and left alone for 21 days.
 */
import { chromium } from "@playwright/test";

const LIMIT = Number(process.env.SHOTS_LIMIT) || 40, named = (process.env.DOMAINS || "").split(/\s+/).filter(Boolean);
const dry = named.length > 0 || process.env.DRY_RUN === "true";
const REFUSED = /just a moment|attention required|access denied|verify (?:that )?you are (?:a )?human|are you a robot|checking your browser|request blocked|403 forbidden|404 not found|page not found|domain (?:is |may be )?for sale|buy this domain|site can.t be reached/i;
const BANNERS = '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], #onetrust-consent-sdk, #usercentrics-root { display: none !important; }';

const store = named.length ? null : await import("./send.mjs");
const domains = named.length ? named : (await store.api(`?limit=${LIMIT}`)).domains;
console.log(`${domains.length} companies need a picture`);
const browser = await chromium.launch();
const encoder = await browser.newPage();

async function take(domain) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", locale: "en-US", acceptDownloads: false });
  try {
    const page = await context.newPage();
    const response = await page.goto(`https://${domain}/`, { waitUntil: "load", timeout: 25_000 });
    if (!response || response.status() >= 400) return { why: `status ${response?.status() ?? "none"}` };
    await page.addStyleTag({ content: BANNERS }).catch(() => {});
    await page.waitForTimeout(3_500);
    const text = `${await page.title()} ${await page.evaluate(() => document.body?.innerText.slice(0, 1_500) ?? "")}`;
    if (REFUSED.test(text.slice(0, 600))) return { why: "blocked or not a company page" };
    if (text.trim().length < 40) return { why: "empty page" };
    const png = (await page.screenshot({ type: "png", timeout: 15_000 })).toString("base64");
    const { url, shades } = await encoder.evaluate(async (data) => {
      const picture = new Image();
      picture.src = `data:image/png;base64,${data}`;
      await picture.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 800 });
      const draw = canvas.getContext("2d");
      draw.drawImage(picture, 0, 0);
      const pixels = draw.getImageData(0, 0, 1280, 800).data, seen = new Set();
      for (let i = 0; i < pixels.length; i += 4 * 97) seen.add((pixels[i] >> 4) * 256 + (pixels[i + 1] >> 4) * 16 + (pixels[i + 2] >> 4));
      return { url: canvas.toDataURL("image/webp", 0.72), shades: seen.size };
    }, png);
    return shades < 4 ? { why: "one flat colour" } : { image: url.split(",")[1] };
  } catch (error) {
    return { why: String(error.message || error).split("\n")[0].slice(0, 90) };
  } finally {
    await context.close();
  }
}

let taken = 0;
const refused = [];
const queue = [...domains];
await Promise.all([0, 1, 2].map(async () => {
  for (let domain = queue.shift(); domain; domain = queue.shift()) {
    const { image, why } = await take(domain);
    console.log(image ? `ok   ${domain} ${Math.round(image.length * 0.75 / 1024)}K` : `none ${domain}: ${why}`);
    if (image) taken += 1; else refused.push(`${domain} (${why})`);
    if (!dry) await store.send(domain, image ?? null).catch((error) => { console.error(`not stored ${domain}: ${error.message}`); process.exitCode = 1; });
  }
}));
await browser.close();
const result = `${taken} of ${domains.length} pictures taken${dry ? ", nothing stored" : ""}. ${refused.length ? `None for: ${refused.join(", ")}` : ""}`;
console.log(process.env.GITHUB_ACTIONS ? `::notice title=Site pictures::${result}` : result);
if (domains.length >= 5 && !taken) process.exitCode = 1;
