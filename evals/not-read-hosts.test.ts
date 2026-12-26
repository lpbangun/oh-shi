import assert from "node:assert/strict";
import test from "node:test";
import { isNotReadHost, NOT_READ_CHROME_ARGS, withoutNotReadHosts } from "../lib/not-read-hosts";
import { decodeEntities } from "../lib/radar/free-check/text";
import { companiesWithoutOwnBoard, companyCheckId } from "../lib/radar/raise-lookup-plan";

test("the block covers the hosts and their subdomains, and no lookalike", () => {
  for (const host of ["ycombinator.com", "www.ycombinator.com", "news.ycombinator.com", "www.workatastartup.com"]) assert.equal(isNotReadHost(host), true, host);
  for (const host of ["notycombinator.com", "ycombinator.com.example", "acme.com"]) assert.equal(isNotReadHost(host), false, host);
  assert.match(NOT_READ_CHROME_ARGS[0], /MAP \*\.ycombinator\.com ~NOTFOUND/);
});

test("a company page that redirects to a blocked host is not followed", async () => {
  const asked: string[] = [];
  const fetcher = withoutNotReadHosts((async (input: string) => {
    asked.push(input);
    if (input === "https://acme.com/careers") return new Response(null, { status: 302, headers: { location: "https://www.ycombinator.com/companies/acme/jobs" } });
    if (input === "https://acme.com/old") return new Response(null, { status: 301, headers: { location: "/new" } });
    return new Response("ok");
  }) as unknown as typeof fetch);
  await assert.rejects(fetcher("https://acme.com/careers"), /is not read/);
  await assert.rejects(fetcher("https://www.ycombinator.com/companies/acme/jobs"), /is not read/);
  assert.equal(await (await fetcher("https://acme.com/old")).text(), "ok");
  assert.deepEqual(asked, ["https://acme.com/careers", "https://acme.com/old", "https://acme.com/new"]);
});

test("hex character codes are decoded, as in links on Hacker News", () => {
  assert.equal(decodeEntities("https:&#x2F;&#x2F;acme.com&#x2F;jobs &#39;a&#39;"), "https://acme.com/jobs 'a'");
});

test("only companies without a source of their own are looked up, new ones first, every 14 days", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  const companies = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id, name: id.toUpperCase(), domain: `${id}.com` }));
  const yc = (companyId: string, enabled = true) => ({ companyId, provider: "yc", enabled });
  const boards = [yc("a"), yc("b"), { companyId: "b", provider: "ashby", enabled: true }, yc("c", false), yc("d"), yc("e"), { companyId: "f", provider: "lever", enabled: true }];
  const mark = (at: string, outcome: string) => ({ at, tries: 1, outcome });
  const state = {
    [companyCheckId("a.com")]: mark("2026-12-01T12:00:00Z", "no_careers_page"),
    [companyCheckId("d.com")]: mark("2026-12-20T12:00:00Z", "no_careers_page"),
    [companyCheckId("e.com")]: mark("2026-12-25T12:00:00Z", "check_failed"),
  };
  const due = companiesWithoutOwnBoard(companies, boards, state, 10, now).map((item) => item.company_domain);
  assert.deepEqual(due, ["c.com", "a.com", "e.com"]);
});
