/**
 * Offline smoke run: serves a fixture site on localhost whose careers page
 * injects an Ashby embed with JS, stubs external hosts, and drives the real
 * checkCompany() with the preinstalled Chromium.
 * Run: HEADLESS_EXECUTABLE=/opt/pw-browsers/chromium/... pnpm exec tsx scripts/discovery/headless-smoke.ts
 */
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { checkCompany } from "./headless-detect";

const pages: Record<string, string> = {
  "/": `<html><body><a href="/company/careers">Careers</a></body></html>`,
  "/company/careers": `<html><body><div id="x"></div><script>
    const s=document.createElement('script');s.src='https://jobs.ashbyhq.com/acme/embed?version=2';document.body.append(s);
  </script></body></html>`,
};
const server = createServer((req, res) => {
  const body = pages[req.url || ""];
  res.writeHead(body ? 200 : 404, { "content-type": "text/html" }).end(body || "");
}).listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const port = (server.address() as { port: number }).port;
const browser = await chromium.launch({
  executablePath: process.env.HEADLESS_EXECUTABLE, args: ["--no-sandbox"],
  ...(process.env.HEADLESS_EXECUTABLE ? {} : { channel: "chrome" }),
});
const result = await checkCompany(browser, {
  domain: "acme.io", companyName: "Acme", websiteUrl: `http://127.0.0.1:${port}/`, careersUrl: null,
}, {
  robotsAllowed: async () => true,
  prepareContext: async (context) => {
    await context.route("https://jobs.ashbyhq.com/**", (route) =>
      route.fulfill({ contentType: "application/javascript", body: "/* stub embed */" }));
  },
});
console.log(JSON.stringify(result));
await browser.close();
server.close();
if (!result.evidenceUrls.includes("https://jobs.ashbyhq.com/acme")) process.exit(1);
