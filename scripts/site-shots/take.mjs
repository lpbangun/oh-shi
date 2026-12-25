/** Takes one picture of a company home page, or says why there is none. */
import { chromium } from "@playwright/test";

const REFUSED = /just a moment|attention required|access denied|verify (?:that )?you are (?:a )?human|are you a robot|checking your browser|request blocked|403 forbidden|404 not found|page not found|domain (?:is |may be )?for sale|buy this domain|site can.t be reached/i;
const BANNERS = '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], #onetrust-consent-sdk, #usercentrics-root { display: none !important; }';

const browser = await chromium.launch();
const encoder = await browser.newPage();
export const close = () => browser.close();

/** Fits a picture into 1280 x 800 (top part, no distortion) and counts its colours, so a blank one is refused. */
export async function encode(data, type) {
  return encoder.evaluate(async ({ data, type }) => {
    const picture = new Image();
    picture.src = `data:${type};base64,${data}`;
    await picture.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 800 });
    const draw = canvas.getContext("2d"), scale = Math.max(1280 / picture.naturalWidth, 800 / picture.naturalHeight);
    draw.drawImage(picture, (1280 - picture.naturalWidth * scale) / 2, 0, picture.naturalWidth * scale, picture.naturalHeight * scale);
    const pixels = draw.getImageData(0, 0, 1280, 800).data, seen = new Set();
    for (let i = 0; i < pixels.length; i += 4 * 97) seen.add((pixels[i] >> 4) * 256 + (pixels[i + 1] >> 4) * 16 + (pixels[i + 2] >> 4));
    return { url: canvas.toDataURL("image/webp", 0.72), shades: seen.size, width: picture.naturalWidth, height: picture.naturalHeight };
  }, { data, type });
}

/** Some companies only have a working certificate for www. */
export async function take(domain) {
  const first = await visit(domain);
  return first.image || domain.startsWith("www.") || !/net::ERR/.test(first.why) ? first : visit(`www.${domain}`);
}

async function visit(domain) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", locale: "en-US", acceptDownloads: false });
  try {
    const page = await context.newPage();
    const response = await page.goto(`https://${domain}/`, { waitUntil: "domcontentloaded", timeout: 25_000 });
    // Some pages never finish loading: show what they have after 12 seconds.
    await page.waitForLoadState("load", { timeout: 12_000 }).catch(() => {});
    if (!response || response.status() >= 400) return { why: `status ${response?.status() ?? "none"}` };
    await page.addStyleTag({ content: BANNERS }).catch(() => {});
    await page.waitForTimeout(3_500);
    // A cookie box without a telling name: a fixed box, not the top bar, that speaks of cookies or privacy.
    await page.evaluate(() => {
      for (const box of document.querySelectorAll("body *")) {
        if (getComputedStyle(box).position !== "fixed" || !/cookie|privacy|consent|tracking tech/i.test(box.innerText ?? "")) continue;
        const { top, height, width } = box.getBoundingClientRect();
        if (top > 100 || (height > 700 && width > 1200 && box.innerText.length < 1_500)) box.style.setProperty("display", "none", "important");
      }
    }).catch(() => {});
    const text = `${await page.title()} ${await page.evaluate(() => document.body?.innerText.slice(0, 1_500) ?? "")}`;
    if (REFUSED.test(text.slice(0, 600))) return { why: "blocked or not a company page" };
    if (text.trim().length < 40) return { why: "empty page" };
    const png = (await page.screenshot({ type: "png", timeout: 15_000 })).toString("base64");
    const { url, shades } = await encode(png, "image/png");
    return shades < 4 ? { why: "one flat colour" } : { image: url.split(",")[1] };
  } catch (error) {
    return { why: String(error.message || error).split("\n")[0].slice(0, 90) };
  } finally {
    await context.close();
  }
}
