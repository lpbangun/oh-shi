/** Takes one picture of a company home page, or says why there is none. */
import { chromium } from "@playwright/test";
import { browserEnv } from "../../lib/browser-env.mjs";

const REFUSED = /just a moment|attention required|access denied|verify (?:that )?you are (?:a )?human|are you a robot|checking your browser|request blocked|403 forbidden|404 not found|page not found|domain (?:is |may be )?for sale|buy this domain|available for acquisition|site is not available|is not available\.? if you want|site can.t be reached/i;
const BANNERS = '[id*="cookie" i], [class*="cookie" i], [id*="consent" i], [class*="consent" i], #onetrust-consent-sdk, #usercentrics-root, [data-shot-hide] { display: none !important; }';

const browser = await chromium.launch({ env: browserEnv() });
const encoder = await browser.newPage();
export const close = () => browser.close();

/** The picture as WebP. "plain" is the share of the most common colour: near 1 for a page that shows nothing. */
async function encode(png) {
  return encoder.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${data}`;
    await picture.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 800 });
    const draw = canvas.getContext("2d");
    draw.drawImage(picture, 0, 0);
    const pixels = draw.getImageData(0, 0, 1280, 800).data, counts = new Map();
    let read = 0;
    for (let i = 0; i < pixels.length; i += 4 * 97, read += 1) {
      const colour = (pixels[i] >> 4) * 256 + (pixels[i + 1] >> 4) * 16 + (pixels[i + 2] >> 4);
      counts.set(colour, (counts.get(colour) ?? 0) + 1);
    }
    const small = Object.assign(document.createElement("canvas"), { width: 720, height: 450 }), smallDraw = small.getContext("2d");
    smallDraw.imageSmoothingQuality = "high";
    smallDraw.drawImage(picture, 0, 0, 720, 450);
    return { image: canvas.toDataURL("image/webp", 0.72).split(",")[1], small: small.toDataURL("image/webp", 0.78).split(",")[1], plain: Math.max(...counts.values()) / read };
  }, png.toString("base64"));
}

/** The 720 pixels wide form of a picture that we have. */
export async function shrink(webp) {
  return encoder.evaluate(async (data) => {
    const picture = new Image();
    picture.src = `data:image/webp;base64,${data}`;
    await picture.decode();
    const canvas = Object.assign(document.createElement("canvas"), { width: 720, height: 450 }), draw = canvas.getContext("2d");
    draw.imageSmoothingQuality = "high";
    draw.drawImage(picture, 0, 0, 720, 450);
    return canvas.toDataURL("image/webp", 0.78).split(",")[1];
  }, webp.toString("base64"));
}

/** Runs in the page. Hides cookie boxes, pop-ups and the dark layer behind them. It clicks nothing, so it accepts nothing. */
export function hideBoxes() {
  // The attribute works with BANNERS, because some sites set their own "display" again.
  const hide = (box) => { box.setAttribute("data-shot-hide", ""); box.style.setProperty("display", "none", "important"); };
  const SPEAKS = /cookie|privacy (?:policy|settings|choices)|your privacy|consent|tracking tech/i;
  const visit = (root) => {
    for (const box of root.querySelectorAll("*")) {
      if (box.shadowRoot) visit(box.shadowRoot);
      const style = getComputedStyle(box);
      if (style.display === "none" || !/fixed|sticky/.test(style.position)) {
        if (box.matches("dialog[open]")) hide(box);
        continue;
      }
      const { top, height, width } = box.getBoundingClientRect(), words = (box.innerText ?? "").trim(), layer = Number(style.zIndex) || 0;
      if (!width || !height) continue;
      const topBar = top < 60 && height < 200, whole = width > 1200 && height > 700;
      const popUp = box.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') || box.querySelector('[role="dialog"], [aria-modal="true"]');
      const middle = !topBar && layer >= 10 && top < 400 && top + height > 400 && width > 300 && width < 1200;
      const frame = box.tagName === "IFRAME" && layer >= 1000 && height > 120;
      const veil = whole && layer >= 10 && words.length < 20 && !box.querySelector("canvas, video, img, svg");
      const cover = whole && layer >= 50 && !box.querySelector("main, nav, header, footer");
      if ((SPEAKS.test(words) && words.length < 2_500 && !topBar) || (popUp && !topBar) || middle || frame || veil || cover) hide(box);
    }
  };
  visit(document);
}

/** Some companies only have a working certificate for www. */
export async function take(domain) {
  const first = await visit(domain);
  return first.image || domain.startsWith("www.") || !/net::ERR/.test(first.why) ? first : visit(`www.${domain}`);
}

async function visit(domain) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce", locale: "en-US", acceptDownloads: false });
  try {
    // Some cookie boxes sit in a closed part of the page: open it, so that hideBoxes can see them.
    await context.addInitScript(() => {
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: "open" }); };
    });
    const page = await context.newPage();
    const response = await page.goto(`https://${domain}/`, { waitUntil: "domcontentloaded", timeout: 25_000 });
    // Some pages never finish loading: show what they have after 12 seconds.
    await page.waitForLoadState("load", { timeout: 12_000 }).catch(() => {});
    if (!response || response.status() >= 400) return { why: `status ${response?.status() ?? "none"}` };
    await page.addStyleTag({ content: BANNERS }).catch(() => {});
    await page.waitForTimeout(3_500);
    await page.evaluate(hideBoxes).catch(() => {});
    // Some boxes come late, or come back once.
    await page.waitForTimeout(1_500);
    await page.evaluate(hideBoxes).catch(() => {});
    const text = `${await page.title()} ${await page.evaluate(() => document.body?.innerText.slice(0, 1_500) ?? "")}`;
    if (REFUSED.test(text.slice(0, 600))) return { why: "blocked or not a company page" };
    if (text.trim().length < 40) return { why: "empty page" };
    const shoot = async () => encode(await page.screenshot({ type: "png", timeout: 15_000 }));
    let shot = await shoot();
    if (shot.plain > 0.92) {
      // Almost nothing to see: some pages need more time.
      await page.waitForTimeout(6_000);
      await page.evaluate(hideBoxes).catch(() => {});
      shot = await shoot();
    }
    return shot.plain > 0.985 ? { why: "nearly empty page" } : { image: shot.image, small: shot.small };
  } catch (error) {
    return { why: String(error.message || error).split("\n")[0].slice(0, 90) };
  } finally {
    await context.close();
  }
}
