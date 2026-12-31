import assert from "node:assert/strict";
import test from "node:test";
import { checkCandidate, findSignalSite, type Signal, type SignalDeps } from "../lib/radar/signal-site";
import type { SearchHit } from "../lib/radar/company-site";

type Page = string | { status: number; body?: string; type?: string };

function fakeFetcher(pages: Record<string, Page>) {
  return (async (input: RequestInfo | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
    const page = pages[url];
    if (page === undefined) return new Response("", { status: 404 });
    if (typeof page === "string") return new Response(page, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    return new Response(page.body || "", { status: page.status, headers: { "content-type": page.type || "text/html; charset=utf-8" } });
  }) as typeof fetch;
}

const html = (title: string, body = "") => `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
const signal = (over: Partial<Signal> = {}): Signal => ({ companyName: "Quillwork Labs", personName: "Dana Quill", roles: [], ...over });
const board = (title: string) => ({ jobs: [{ id: "1", title, jobUrl: "https://jobs.ashbyhq.com/cinderport/1", location: "New York", isListed: true, publishedAt: "2026-12-01T00:00:00Z" }] });

test("person_on_site: the writer's first and last name on a people page accepts the site", async () => {
  const pages = {
    "https://quillworklabs.com/": html("Quillwork Labs", `<a href="/about">About us</a>`),
    "https://quillworklabs.com/about": html("About", "Dana Quill, founder."),
  };
  const out = await findSignalSite(signal(), { fetcher: fakeFetcher(pages) });
  assert.deepEqual(out, { domain: "quillworklabs.com", proof: "person_on_site", reason: "accepted" });
});

test("role_on_board: an equal title on the board that the site links accepts the site", async () => {
  const pages = {
    "https://cinderportsystems.com/": html("Cinderport Systems", `<a href="https://jobs.ashbyhq.com/cinderport">Open roles</a>`),
    "https://api.ashbyhq.com/posting-api/job-board/cinderport?includeCompensation=true": { status: 200, type: "application/json", body: JSON.stringify(board("Founding Engineer")) },
  };
  const out = await findSignalSite(signal({ companyName: "Cinderport Systems", personName: "Nora Vale", roles: ["Founding Engineer"] }), { fetcher: fakeFetcher(pages) });
  assert.deepEqual(out, { domain: "cinderportsystems.com", proof: "role_on_board", reason: "accepted" });
});

test("person_with_site: a search result names the person, company and domain", async () => {
  const queries: string[] = [];
  const hit: SearchHit = { title: "Tessa Marlow - Larkspur", url: "https://www.linkedin.com/in/tessa-marlow", snippet: "Tessa Marlow designs at Larkspur. https://larkspur.com" };
  const out = await findSignalSite(signal({ companyName: "Larkspur", personName: "Tessa Marlow" }), {
    fetcher: fakeFetcher({ "https://larkspur.com/": html("Larkspur", "Design tools for small teams.") }),
    search: async (query) => { queries.push(query); return query.includes("Tessa Marlow") ? [hit] : []; },
  });
  assert.deepEqual(out, { domain: "larkspur.com", proof: "person_with_site", reason: "accepted" });
  assert.deepEqual(queries, [`"Larkspur" "Tessa Marlow"`, "Larkspur startup official website"]);
});

test("a home page with the right company name and no proof gives no_proof", async () => {
  const out = await findSignalSite(signal({ companyName: "Copperwren Labs", personName: "Ann Reed" }), {
    fetcher: fakeFetcher({ "https://copperwrenlabs.com/": html("Copperwren Labs", "We make desk lamps.") }),
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("only the first name on the page gives no proof", async () => {
  const out = await findSignalSite(signal({ companyName: "Bramblex Robotics", personName: "Dana Quill" }), {
    fetcher: fakeFetcher({ "https://bramblexrobotics.com/": html("Bramblex Robotics", "Dana leads engineering.") }),
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("a role that is only similar to a board title gives no proof", async () => {
  const pages = {
    "https://cinderportsystems.com/": html("Cinderport Systems", `<a href="https://jobs.ashbyhq.com/cinderport">Open roles</a>`),
    "https://api.ashbyhq.com/posting-api/job-board/cinderport?includeCompensation=true": { status: 200, type: "application/json", body: JSON.stringify(board("Senior Founding Engineer")) },
  };
  const out = await findSignalSite(signal({ companyName: "Cinderport Systems", personName: "Nora Vale", roles: ["Founding Engineer"] }), { fetcher: fakeFetcher(pages) });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("a common short name with an equal role title gives no proof", async () => {
  const pages = {
    "https://zorbl.com/": html("Zorbl", `<a href="https://jobs.ashbyhq.com/cinderport">Open roles</a>`),
    "https://api.ashbyhq.com/posting-api/job-board/cinderport?includeCompensation=true": { status: 200, type: "application/json", body: JSON.stringify(board("Product Designer")) },
  };
  const out = await findSignalSite(signal({ companyName: "Zorbl", personName: "Nora Vale", roles: ["Product Designer"] }), { fetcher: fakeFetcher(pages) });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("a same-name company on our own list proves with its own board titles, also for a short name", async () => {
  const deps: SignalDeps = {
    fetcher: fakeFetcher({ "https://zorblhq.com/": html("Welcome", "A small studio.") }),
    ours: [{ domain: "zorblhq.com", jobTitles: ["Product Designer"] }],
  };
  const result = await checkCandidate(signal({ companyName: "Zorbl", personName: "Nora Vale", roles: ["Product Designer"] }), "zorblhq.com", deps);
  assert.deepEqual(result, { domain: "zorblhq.com", proof: "role_on_board", reject: null });
});

test("two proven sites give two_companies", async () => {
  const pages = {
    "https://northstaralpha.com/": html("Northstar Robotics", "Ann Reed, founder."),
    "https://northstarbeta.com/": html("Northstar Robotics", "Ann Reed, founder."),
  };
  const out = await findSignalSite(signal({ companyName: "Northstar Robotics", personName: "Ann Reed" }), {
    fetcher: fakeFetcher(pages),
    ours: [{ domain: "northstaralpha.com" }, { domain: "northstarbeta.com" }],
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "two_companies" });
});

test("a 403 site is accepted only by a search result that names person, company and domain", async () => {
  const fetcher = fakeFetcher({ "https://oakhollow.com/": { status: 403, body: html("Oakhollow") } });
  const input = signal({ companyName: "Oakhollow", personName: "Mina Park" });
  assert.deepEqual(await findSignalSite(input, { fetcher }), { domain: null, proof: null, reason: "no_proof" });
  const noDomain: SearchHit = { title: "Mina Park - Oakhollow", url: "https://www.linkedin.com/in/mina-park", snippet: "Mina Park works at Oakhollow." };
  assert.deepEqual(await findSignalSite(input, { fetcher, search: async () => [noDomain] }), { domain: null, proof: null, reason: "no_proof" });
  const withDomain: SearchHit = { ...noDomain, snippet: "Mina Park works at Oakhollow. https://oakhollow.com" };
  assert.deepEqual(await findSignalSite(input, { fetcher, search: async () => [withDomain] }), { domain: "oakhollow.com", proof: "person_with_site", reason: "accepted" });
});

test("a parked page is refused even on our own list", async () => {
  const pages = {
    "https://amberloom.com/": html("Amberloom", "Amberloom. Ivy Stone, founder. This domain is for sale! Make an offer on this domain."),
  };
  const out = await findSignalSite(signal({ companyName: "Amberloom", personName: "Ivy Stone" }), {
    fetcher: fakeFetcher(pages),
    ours: [{ domain: "amberloom.com" }],
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("a 1.5 MB home page that names the person is read and accepted", async () => {
  const body = `${"x".repeat(1_500_000)} Dana Quill, founder.`;
  const out = await findSignalSite(signal(), {
    fetcher: fakeFetcher({ "https://quillworklabs.com/": html("Quillwork Labs", body) }),
  });
  assert.deepEqual(out, { domain: "quillworklabs.com", proof: "person_on_site", reason: "accepted" });
});

test("a candidate that throws is rejected and the next candidate is still checked", async () => {
  const base = fakeFetcher({ "https://provensite.com/": html("Northstar Robotics", "Ann Reed, founder.") });
  const fetcher = (async (input: RequestInfo | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url).hostname === "throwone.com") {
      if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
      const stream = new ReadableStream({ start(controller) { controller.error(new Error("boom")); } });
      return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
    }
    return base(input);
  }) as typeof fetch;
  const out = await findSignalSite(signal({ companyName: "Northstar Robotics", personName: "Ann Reed" }), {
    fetcher,
    ours: [{ domain: "throwone.com" }, { domain: "provensite.com" }],
  });
  assert.deepEqual(out, { domain: "provensite.com", proof: "person_on_site", reason: "accepted" });
});

test("a people page at /about/our-team/ is read", async () => {
  const pages = {
    "https://quillworklabs.com/": html("Quillwork Labs", `<a href="/about/our-team/">Team</a>`),
    "https://quillworklabs.com/about/our-team/": html("Our team", "Dana Quill, founder."),
  };
  const out = await findSignalSite(signal(), { fetcher: fakeFetcher(pages) });
  assert.deepEqual(out, { domain: "quillworklabs.com", proof: "person_on_site", reason: "accepted" });
});

test("a comma and another name between the first and last name do not prove a person", async () => {
  const out = await findSignalSite(signal({ companyName: "Harborline Labs", personName: "Mike Harmon" }), {
    fetcher: fakeFetcher({ "https://harborlinelabs.com/": html("Harborline Labs", "Mike Smith, Harmon Jones") }),
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("a last name of one letter gives no person proof", async () => {
  const out = await findSignalSite(signal({ companyName: "Alderwick Labs", personName: "Connor H" }), {
    fetcher: fakeFetcher({ "https://alderwicklabs.com/": html("Alderwick Labs", "Connor H, founder.") }),
  });
  assert.deepEqual(out, { domain: null, proof: null, reason: "no_proof" });
});

test("Unicode names match with word limits, and one middle name or initial is allowed", async () => {
  const pages = {
    "https://cafetalworks.com/": html("Cafetal Works", "José Núñez, fundador."),
    "https://harborlinelabs.com/": html("Harborline Labs", "Mike J. Harmon and Mike James Harmon."),
  };
  assert.deepEqual(await findSignalSite(signal({ companyName: "Cafetal Works", personName: "José Núñez" }), { fetcher: fakeFetcher(pages) }), {
    domain: "cafetalworks.com", proof: "person_on_site", reason: "accepted",
  });
  assert.deepEqual(await findSignalSite(signal({ companyName: "Harborline Labs", personName: "Mike Harmon" }), { fetcher: fakeFetcher(pages) }), {
    domain: "harborlinelabs.com", proof: "person_on_site", reason: "accepted",
  });
});
