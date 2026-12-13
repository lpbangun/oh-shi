import assert from "node:assert/strict";
import test from "node:test";
import { classifyCanonicalDiscoveryAttempt } from "../lib/canonical-discovery-attempt";
import { isRobotsRefusal } from "../lib/ats-slug-probe";

const page = (body: string, status = 200, type = "text/html") =>
  new Response(body, { status, headers: { "content-type": type } });

// Website is fully crawlable, but one ATS host (Personio here) disallows its
// XML feed in robots.txt. That used to park the employer as "robots blocked".
function fetcherWithAtsRobotsRefusal() {
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") {
      return url.hostname.includes("jobs.personio.")
        ? page("User-agent: *\nDisallow: /xml", 200, "text/plain")
        : page("User-agent: *\nAllow: /", 200, "text/plain");
    }
    if (url.hostname === "acme-widgets.com" || url.hostname === "www.acme-widgets.com") {
      return page("<html><body><a href='/about'>About</a></body></html>");
    }
    return page("{}", 404, "application/json");
  }) as typeof fetch;
}

test("an ATS host robots refusal no longer parks the employer as robots-blocked", async () => {
  const attempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://acme-widgets.com/",
    normalizedDomain: "acme-widgets.com",
    companyName: "Acme Widgets",
  }, fetcherWithAtsRobotsRefusal(), { now: "2026-12-10T00:00:00.000Z" });
  assert.notEqual(attempt.lastOutcome, "probe_blocked");
  assert.equal(attempt.lastOutcome, "no_ats_detected");
});

test("only the website-wide refusal still counts as blocked", async () => {
  const fetcher = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return page("User-agent: *\nDisallow: /", 200, "text/plain");
    return page("{}", 404, "application/json");
  }) as typeof fetch;
  const attempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://closed.example/",
    normalizedDomain: "closed.example",
    companyName: "Closed Example",
  }, fetcher, { now: "2026-12-10T00:00:00.000Z" });
  assert.equal(attempt.lastOutcome, "probe_blocked");
  assert.equal(attempt.lastError, "robots_policy_disallows_all_website_probes");
  assert.equal(isRobotsRefusal(new Error("robots_redirect_not_https")), true);
  assert.equal(isRobotsRefusal(new Error("fetch failed")), false);

});
