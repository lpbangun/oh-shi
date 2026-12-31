import assert from "node:assert/strict";
import test from "node:test";
import { distinctiveSlug, probeAtsBySlug } from "../lib/ats-slug-probe";
import { boardOwner, sitesInText } from "../lib/board-identity";

test("a board's own words say whose board it is", () => {
  assert.equal(boardOwner({ domain: "grey.co", jobTexts: ["Grey is part of WPP. https://www.wpp.com/careers"] }).verdict, "other");
  assert.equal(boardOwner({ domain: "vibe.codes", jobTexts: ["See https://vibe.co"] }).verdict, "similar");
  assert.equal(boardOwner({ domain: "distro.app", jobTexts: ["We hire a consultant."] }).verdict, "unknown");
  assert.equal(boardOwner({ domain: "acme.ai", jobTexts: ["Write to jobs@acme.ai", "https://other.com https://other.com"] }).verdict, "own");
  assert.equal(boardOwner({ domain: "float.xyz", website: "https://floatfinancial.com", jobTexts: [""] }).verdict, "other");
});

test("press and tool links are not an employer", () => {
  assert.deepEqual([...sitesInText("https://techcrunch.com/x https://job-boards.greenhouse.io/a https://www.nex.com/")], ["nex.com"]);
});

test("a short common name needs more proof than the same word in the address", async () => {
  assert.equal(distinctiveSlug("surge", "surge.app"), false);
  assert.equal(distinctiveSlug("surge", "surge.com"), true);
  assert.equal(distinctiveSlug("impossiblemetals", "impossiblemetals.io"), true);
  assert.equal(distinctiveSlug("figureai", "figure.ai"), true);
  assert.equal(distinctiveSlug("figure", "figure.ai"), false);
  const board = (text: string) => (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    if (!url.includes("api.lever.co")) return new Response("{}", { status: 404 });
    return Response.json([{
      id: "1", text: "Consultant", hostedUrl: "https://jobs.lever.co/distro/1", applyUrl: "https://jobs.lever.co/distro/1/apply",
      categories: { location: "New York, NY" }, country: "US", createdAt: 1_798_000_000_000, descriptionPlain: text, description: text, lists: [],
    }]);
  }) as typeof fetch;
  const probe = (domain: string, text: string) => probeAtsBySlug(domain, "Distro", { fetcher: board(text), providers: ["lever"], aliases: false });
  assert.equal(await probe("distro.app", "We hire a consultant."), null);
  assert.equal(await probe("distro.app", "More at https://www.vensure.com"), null);
  assert.equal((await probe("distro.app", "More at https://distro.app"))?.confirmedBy, "postings_domain");
  assert.equal((await probe("distro.com", "We hire a consultant."))?.confirmedBy, "board_url");
});
