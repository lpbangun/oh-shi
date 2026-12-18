// usage: node render.mjs urls.txt out.jsonl   (urls.txt lines: name|https://root)
import { chromium } from "playwright";
import fs from "node:fs";
const [inFile, outFile] = process.argv.slice(2);
const ATS = [["ashby",/ashbyhq\.com/],["greenhouse",/greenhouse\.io/],["lever",/lever\.co/],["workable",/workable\.com/],["recruitee",/recruitee\.com/],["personio",/personio\.(de|com)/],["smartrecruiters",/smartrecruiters\.com/],["workday",/myworkday(jobs)?\.com/],["rippling",/rippling\.com/],["gem",/jobs\.gem\.com/],["dover",/dover\.(io|com)/],["teamtailor",/teamtailor/],["bamboohr",/bamboohr\.com/],["yc",/workatastartup\.com|ycombinator\.com\/companies\/[^/]+\/jobs/],["wellfound",/wellfound\.com/],["notion",/notion\.site/],["breezy",/breezy\.hr/],["jazzhr",/applytojob\.com/]];
const lines = fs.readFileSync(inFile, "utf8").split("\n").filter(Boolean);
const browser = await chromium.launch({ args: ["--disable-dev-shm-usage"] });
const out = fs.createWriteStream(outFile);
for (const line of lines) {
  const [name, root] = line.split("|");
  const ctx = await browser.newContext({ userAgent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36" });
  const page = await ctx.newPage(); const hosts = new Set();
  page.on("request", (r) => { try { hosts.add(r.url()); } catch {} });
  const t0 = Date.now(); let result = { name, root, ok: false };
  for (const target of [`${root.replace(/\/+$/,"")}/careers`, root]) {
    try {
      const resp = await page.goto(target, { waitUntil: "domcontentloaded", timeout: 25000 });
      await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
      const html = await page.content(); const text = (await page.innerText("body").catch(() => "")).slice(0, 200000);
      const links = await page.$$eval("a[href], iframe[src]", (els) => els.map((e) => e.href || e.src)).catch(() => []);
      const blob = [...hosts, ...links, html.slice(0, 2000000)].join("\n");
      const ats = ATS.filter(([, re]) => re.test(blob)).map(([n]) => n);
      const jsonld = /"@type"\s*:\s*"JobPosting"/i.test(html);
      const jobLinks = links.filter((h) => /\/(jobs?|careers?|positions?|openings?)\/[^/?#]{3,}/i.test(h)).length;
      const hiringText = /(open (roles|positions)|job openings|we'?re hiring|join (our|the) team|current openings|apply now|view (all )?(jobs|roles|openings))/i.test(text);
      const blocked = (resp && resp.status() >= 400) || /just a moment|verify you are human|access denied|captcha/i.test(text.slice(0, 3000));
      result = { name, root, target, status: resp?.status(), ok: true, ats, jsonld, jobLinks, hiringText, blocked };
      if (ats.length || jsonld || jobLinks >= 2) break;
    } catch (e) { result = { name, root, target, ok: false, error: String(e.message).slice(0, 120) }; }
  }
  result.ms = Date.now() - t0; out.write(JSON.stringify(result) + "\n"); await ctx.close();
}
await browser.close(); out.end();
