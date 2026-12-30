import assert from "node:assert/strict";
import test from "node:test";
import {
  detectAtsCandidatesFromHtml,
  detectAtsFromLinks,
} from "../lib/ats-adapters";
import { classifyCanonicalDiscoveryAttempt } from "../lib/canonical-discovery-attempt";

const ALLOWED_PROVIDERS = new Set([
  "ashby",
  "greenhouse",
  "lever",
  "workable",
  "recruitee",
  "personio",
  "smartrecruiters",
  "structured",
]);

const PERSONIO_XML = `<?xml version="1.0" encoding="UTF-8"?>
<workzag-jobs>
  <position>
    <id>42</id>
    <office>Remote - United States</office>
    <department>Engineering</department>
    <name>Infrastructure Engineer</name>
    <jobDescriptions>
      <jobDescription>
        <name>Role</name>
        <value><![CDATA[<p>Build reliable systems.</p>]]></value>
      </jobDescription>
    </jobDescriptions>
    <employmentType>permanent</employmentType>
    <schedule>full-time</schedule>
    <createdAt>2026-07-29T12:00:00+00:00</createdAt>
  </position>
</workzag-jobs>`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function html(body: string, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function xml(body: string) {
  return new Response(body, {
    headers: { "content-type": "application/xml" },
  });
}

function usAshby(board: string) {
  return {
    jobs: [{
      id: `${board}-1`,
      title: "Platform Engineer",
      department: "Engineering",
      location: "Remote",
      isRemote: true,
      employmentType: "Full-time",
      jobUrl: `https://jobs.ashbyhq.com/${board}/ash-1`,
      publishedAt: "2026-07-01T00:00:00Z",
    }],
  };
}

function usGreenhouse(board: string) {
  return {
    jobs: [{
      id: 101,
      title: "Platform Engineer",
      location: { name: "New York, NY" },
      departments: [{ name: "Engineering" }],
      absolute_url: `https://boards.greenhouse.io/${board}/jobs/101`,
      updated_at: "2026-07-02T00:00:00Z",
    }],
  };
}

function usLever(board: string) {
  return [{
    id: `${board}-lev`,
    text: "Platform Engineer",
    categories: { team: "Engineering", location: "Remote - US", commitment: "Full-time" },
    workplaceType: "remote",
    hostedUrl: `https://jobs.lever.co/${board}/lev-1`,
    createdAt: 1_772_323_200_000,
  }];
}

function usWorkable(board: string) {
  return {
    jobs: [{
      shortcode: "W100",
      title: "Account Executive",
      department: "Sales",
      location: { location_str: "Austin, TX" },
      url: "https://apply.workable.com/j/W100",
      application_url: "https://apply.workable.com/j/W100/apply",
      published_on: "2026-07-03",
      description: "<p>Build the sales pipeline.</p>",
    }],
  };
}

function usRecruitee(board: string) {
  return {
    offers: [{
      id: 5,
      title: "Platform Engineer",
      status: "published",
      department: "Engineering",
      locations: [{
        name: "Remote US",
        city: "Remote",
        country: "United States",
        country_code: "US",
      }],
      remote: true,
      employment_type_code: "fulltime_permanent",
      careers_url: `https://${board}.recruitee.com/o/platform-engineer`,
      careers_apply_url: `https://${board}.recruitee.com/o/platform-engineer/c/new`,
      published_at: "2026-07-29 12:00:00 UTC",
      description: "<p>Build the platform.</p>",
    }],
  };
}

type CohortMember = {
  id: string;
  domain: string;
  companyName: string;
  websiteUrl: string;
  homepage: string;
  extraPages?: Record<string, string>;
  expectedProvider: string;
  expectedBoardId: string;
  expectedCareersUrl: string;
  baselineError: "canonical_ats_not_detected";
};

/**
 * Frozen pre-change misses. Members were selected before implementation for
 * pages that expose a supported board only via iframe/src/JS/career-host/open-roles,
 * which href-only detection recorded as canonical_ats_not_detected.
 */
const FROZEN_MISS_COHORT: readonly CohortMember[] = [
  {
    id: "gh-iframe",
    domain: "ghiframe.example",
    companyName: "Gh Iframe",
    websiteUrl: "https://ghiframe.example/",
    homepage: '<iframe src="https://boards.greenhouse.io/embed/job_board?for=ghiframe"></iframe>',
    expectedProvider: "greenhouse",
    expectedBoardId: "ghiframe",
    expectedCareersUrl: "https://job-boards.greenhouse.io/ghiframe",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "gh-job-boards-embed",
    domain: "ghboards.example",
    companyName: "Gh Boards",
    websiteUrl: "https://ghboards.example/",
    homepage: '<iframe src="https://job-boards.greenhouse.io/embed/job_board?for=ghboards"></iframe>',
    expectedProvider: "greenhouse",
    expectedBoardId: "ghboards",
    expectedCareersUrl: "https://job-boards.greenhouse.io/ghboards",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "gh-js-string",
    domain: "ghjs.example",
    companyName: "Gh Js",
    websiteUrl: "https://ghjs.example/",
    homepage: '<script>window.JOBS="https://boards.greenhouse.io/ghjs/jobs/1"</script>',
    expectedProvider: "greenhouse",
    expectedBoardId: "ghjs",
    expectedCareersUrl: "https://job-boards.greenhouse.io/ghjs",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "ashby-script-src",
    domain: "ashbysrc.example",
    companyName: "Ashby Src",
    websiteUrl: "https://ashbysrc.example/",
    homepage: '<script src="https://jobs.ashbyhq.com/ashbysrc/embed"></script>',
    expectedProvider: "ashby",
    expectedBoardId: "ashbysrc",
    expectedCareersUrl: "https://jobs.ashbyhq.com/ashbysrc",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "ashby-config",
    domain: "ashbycfg.example",
    companyName: "Ashby Cfg",
    websiteUrl: "https://ashbycfg.example/",
    homepage: '<script>window.Ashby={board:"https://jobs.ashbyhq.com/ashbycfg"}</script>',
    expectedProvider: "ashby",
    expectedBoardId: "ashbycfg",
    expectedCareersUrl: "https://jobs.ashbyhq.com/ashbycfg",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "lever-jsonld",
    domain: "leverjson.example",
    companyName: "Lever Json",
    websiteUrl: "https://leverjson.example/",
    homepage: '<script type="application/ld+json">{"url":"https://jobs.lever.co/leverjson/role"}</script>',
    expectedProvider: "lever",
    expectedBoardId: "leverjson",
    expectedCareersUrl: "https://jobs.lever.co/leverjson",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "lever-data-src",
    domain: "leverdata.example",
    companyName: "Lever Data",
    websiteUrl: "https://leverdata.example/",
    homepage: '<div data-src="https://jobs.lever.co/leverdata/posting"></div>',
    expectedProvider: "lever",
    expectedBoardId: "leverdata",
    expectedCareersUrl: "https://jobs.lever.co/leverdata",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "workable-iframe",
    domain: "workiframe.example",
    companyName: "Work Iframe",
    websiteUrl: "https://workiframe.example/",
    homepage: '<iframe src="https://apply.workable.com/workiframe/"></iframe>',
    expectedProvider: "workable",
    expectedBoardId: "workiframe",
    expectedCareersUrl: "https://apply.workable.com/workiframe/",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "recruitee-iframe",
    domain: "reciframe.example",
    companyName: "Rec Iframe",
    websiteUrl: "https://reciframe.example/",
    homepage: '<iframe src="https://reciframe.recruitee.com/"></iframe>',
    expectedProvider: "recruitee",
    expectedBoardId: "reciframe",
    expectedCareersUrl: "https://reciframe.recruitee.com/",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "personio-iframe",
    domain: "persiframe.example",
    companyName: "Pers Iframe",
    websiteUrl: "https://persiframe.example/",
    homepage: '<iframe src="https://persiframe.jobs.personio.com/"></iframe>',
    expectedProvider: "personio",
    expectedBoardId: "persiframe.jobs.personio.com",
    expectedCareersUrl: "https://persiframe.jobs.personio.com/",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "open-roles-path",
    domain: "openroles.example",
    companyName: "Open Roles",
    websiteUrl: "https://openroles.example/",
    homepage: '<a href="/open-roles">See roles</a>',
    extraPages: {
      "https://openroles.example/open-roles": '<a href="https://jobs.ashbyhq.com/openroles/job-1">Apply</a>',
    },
    expectedProvider: "ashby",
    expectedBoardId: "openroles",
    expectedCareersUrl: "https://jobs.ashbyhq.com/openroles",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "join-path",
    domain: "joinpath.example",
    companyName: "Join Path",
    websiteUrl: "https://joinpath.example/",
    homepage: '<a href="/join">Join</a>',
    extraPages: {
      "https://joinpath.example/join": '<a href="https://jobs.lever.co/joinpath/role">Role</a>',
    },
    expectedProvider: "lever",
    expectedBoardId: "joinpath",
    expectedCareersUrl: "https://jobs.lever.co/joinpath",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "careers-subdomain",
    domain: "joincareers.example",
    companyName: "Join Careers",
    websiteUrl: "https://joincareers.example/",
    homepage: '<a href="https://careers.joincareers.example/">Careers</a>',
    extraPages: {
      "https://careers.joincareers.example/":
        '<iframe src="https://jobs.ashbyhq.com/joincareers/embed"></iframe>',
    },
    expectedProvider: "ashby",
    expectedBoardId: "joincareers",
    expectedCareersUrl: "https://jobs.ashbyhq.com/joincareers",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-empty",
    domain: "emptycareers.example",
    companyName: "Empty Careers",
    websiteUrl: "https://emptycareers.example/",
    homepage: "<p>We are not hiring.</p>",
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-blog",
    domain: "atsblog.example",
    companyName: "Ats Blog",
    websiteUrl: "https://atsblog.example/",
    homepage: "<p>We evaluated Greenhouse last year.</p>",
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-for-param",
    domain: "forparam.example",
    companyName: "For Param",
    websiteUrl: "https://forparam.example/",
    homepage: '<link rel="stylesheet" href="https://cdn.forparam.example/app.css?for=acme">',
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-linkedin",
    domain: "linkedinonly.example",
    companyName: "Linkedin Only",
    websiteUrl: "https://linkedinonly.example/",
    homepage: '<a href="https://www.linkedin.com/company/acme">Team</a>',
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-workday-mention",
    domain: "workdaymention.example",
    companyName: "Workday Mention",
    websiteUrl: "https://workdaymention.example/",
    homepage: "<p>Apply in Workday after login.</p>",
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-getro",
    domain: "getromention.example",
    companyName: "Getro Mention",
    websiteUrl: "https://getromention.example/",
    homepage: "<p>Portfolio jobs via Getro.</p>",
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
  {
    id: "still-miss-obfuscated",
    domain: "obfuscated.example",
    companyName: "Obfuscated",
    websiteUrl: "https://obfuscated.example/",
    homepage: "<script>const b=['ash','by'];</script>",
    expectedProvider: "",
    expectedBoardId: "",
    expectedCareersUrl: "",
    baselineError: "canonical_ats_not_detected",
  },
];

type PositiveControl = {
  id: string;
  domain: string;
  companyName: string;
  websiteUrl: string;
  homepage: string;
  expectedProvider: string;
  expectedBoardId: string;
  expectedCareersUrl: string;
};

const POSITIVE_CONTROLS: readonly PositiveControl[] = [
  {
    id: "href-ashby",
    domain: "hrefashby.example",
    companyName: "Href Ashby",
    websiteUrl: "https://hrefashby.example/",
    homepage: '<a href="https://jobs.ashbyhq.com/hrefashby/job-1">Apply</a>',
    expectedProvider: "ashby",
    expectedBoardId: "hrefashby",
    expectedCareersUrl: "https://jobs.ashbyhq.com/hrefashby",
  },
  {
    id: "href-greenhouse",
    domain: "hrefgh.example",
    companyName: "Href Gh",
    websiteUrl: "https://hrefgh.example/",
    homepage: '<a href="https://job-boards.greenhouse.io/hrefgh/jobs/1">Apply</a>',
    expectedProvider: "greenhouse",
    expectedBoardId: "hrefgh",
    expectedCareersUrl: "https://job-boards.greenhouse.io/hrefgh",
  },
  {
    id: "href-lever",
    domain: "hreflever.example",
    companyName: "Href Lever",
    websiteUrl: "https://hreflever.example/",
    homepage: '<a href="https://jobs.lever.co/hreflever/role">Apply</a>',
    expectedProvider: "lever",
    expectedBoardId: "hreflever",
    expectedCareersUrl: "https://jobs.lever.co/hreflever",
  },
  {
    id: "href-recruitee",
    domain: "hrefrec.example",
    companyName: "Href Rec",
    websiteUrl: "https://hrefrec.example/",
    homepage: '<a href="https://hrefrec.recruitee.com/o/role">Apply</a>',
    expectedProvider: "recruitee",
    expectedBoardId: "hrefrec",
    expectedCareersUrl: "https://hrefrec.recruitee.com/",
  },
];

function boardPayload(provider: string, boardId: string, kind: "us" | "empty" | "nonus" | "incomplete") {
  if (kind === "incomplete") {
    if (provider === "greenhouse") return { jobs: [{ id: 1, title: "Engineer" }] };
    if (provider === "ashby") return { jobs: [{ id: "x", title: "Engineer" }] };
    if (provider === "lever") return [{ id: "x", text: "Engineer" }];
    return { jobs: [{ title: "Engineer" }] };
  }
  if (kind === "empty") {
    if (provider === "lever") return [];
    if (provider === "recruitee") return { offers: [] };
    if (provider === "personio") return "<workzag-jobs></workzag-jobs>";
    return { jobs: [] };
  }
  if (kind === "nonus") {
    if (provider === "ashby") {
      return {
        jobs: [{
          id: "eu-1",
          title: "Engineer",
          location: "Berlin, Germany",
          isRemote: false,
          jobUrl: `https://jobs.ashbyhq.com/${boardId}/eu-1`,
        }],
      };
    }
  }
  if (provider === "ashby") return usAshby(boardId);
  if (provider === "greenhouse") return usGreenhouse(boardId);
  if (provider === "lever") return usLever(boardId);
  if (provider === "workable") return usWorkable(boardId);
  if (provider === "recruitee") return usRecruitee(boardId);
  if (provider === "personio") return PERSONIO_XML;
  throw new Error(`no payload for ${provider}`);
}

function isCompanyPageHost(hostname: string) {
  return hostname.endsWith(".example") || hostname === "example";
}

function makeFetcher(options: {
  pages: Record<string, string>;
  extraPages?: Record<string, string>;
  payloadKind?: "us" | "empty" | "nonus" | "incomplete";
  requested?: string[];
  boards?: Set<string>;
}) {
  const requested = options.requested || [];
  const payloadKind = options.payloadKind || "us";
  const boards = options.boards;
  const allows = (provider: string, boardId: string) =>
    !boards || boards.has(`${provider}:${boardId.toLowerCase()}`);
  const fetcher = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    requested.push(url.href);
    if (url.pathname === "/robots.txt") {
      return html("User-agent: *\nAllow: /");
    }
    const extra = options.extraPages?.[url.href];
    if (extra !== undefined) return html(extra);
    const page = options.pages[url.pathname];
    if (page !== undefined && isCompanyPageHost(url.hostname)) return html(page);
    if (url.hostname === "api.ashbyhq.com") {
      const board = decodeURIComponent(url.pathname.split("/").pop() || "");
      if (!allows("ashby", board)) return json({}, 404);
      return json(boardPayload("ashby", board, payloadKind));
    }
    if (url.hostname === "boards-api.greenhouse.io") {
      const parts = url.pathname.split("/").filter(Boolean);
      const board = decodeURIComponent(parts[2] || "");
      if (!allows("greenhouse", board)) return json({}, 404);
      if (parts[3] === "jobs") return json(boardPayload("greenhouse", board, payloadKind));
      return json({ name: board });
    }
    if (url.hostname === "api.lever.co") {
      const board = decodeURIComponent(url.pathname.split("/")[3] || "");
      if (!allows("lever", board)) return json({}, 404);
      return json(boardPayload("lever", board, payloadKind));
    }
    if (url.hostname === "www.workable.com") {
      const board = decodeURIComponent(url.pathname.split("/")[3] || "");
      if (!allows("workable", board)) return json({}, 404);
      return json(boardPayload("workable", board, payloadKind));
    }
    if (url.hostname.endsWith(".recruitee.com") && url.pathname.startsWith("/api/offers")) {
      const board = url.hostname.split(".")[0];
      if (!allows("recruitee", board)) return json({}, 404);
      return json(boardPayload("recruitee", board, payloadKind));
    }
    if (url.hostname.includes("jobs.personio.")) {
      if (!allows("personio", url.hostname)) {
        return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
      }
      const payload = boardPayload("personio", url.hostname, payloadKind);
      return xml(typeof payload === "string" ? payload : "<workzag-jobs></workzag-jobs>");
    }
    return html("Not found", 404);
  }) as typeof fetch;
  return { fetcher, requested };
}

test("frozen detect-yield cohort recovers canonical_ats_not_detected with existing adapters", async () => {
  assert.equal(FROZEN_MISS_COHORT.length, 20, "cohort denominator is frozen at 20");
  assert.ok(FROZEN_MISS_COHORT.every((row) => row.baselineError === "canonical_ats_not_detected"));

  const recovered: Array<{ id: string; provider: string; boardId: string }> = [];
  for (const member of FROZEN_MISS_COHORT) {
    const { fetcher } = makeFetcher({
      pages: { "/": member.homepage },
      extraPages: member.extraPages,
      boards: member.expectedProvider
        ? new Set([`${member.expectedProvider}:${member.expectedBoardId.toLowerCase()}`])
        : new Set(),
    });
    const attempt = await classifyCanonicalDiscoveryAttempt({
      websiteUrl: member.websiteUrl,
      normalizedDomain: member.domain,
      companyName: member.companyName,
    }, fetcher, { allowActivation: true, now: "2026-09-16T00:00:00.000Z" });

    if (!member.expectedProvider) {
      assert.equal(attempt.activatedEligible, false, `${member.id} must stay inactive`);
      assert.equal(attempt.lastError, "canonical_ats_not_detected", member.id);
      continue;
    }
    assert.equal(attempt.lastError, null, member.id);
    assert.equal(attempt.activatedEligible, true, member.id);
    assert.equal(attempt.queueStatus, "active", member.id);
    assert.ok(attempt.detection);
    assert.equal(attempt.detection.provider, member.expectedProvider, member.id);
    assert.equal(attempt.detection.boardId, member.expectedBoardId, member.id);
    assert.equal(attempt.detection.careersUrl, member.expectedCareersUrl, member.id);
    assert.ok(ALLOWED_PROVIDERS.has(attempt.detection.provider), member.id);
    assert.ok(attempt.jobs.length >= 1, member.id);
    assert.ok(attempt.jobs.every((job) => /^https:\/\//.test(job.canonicalUrl)));
    recovered.push({
      id: member.id,
      provider: attempt.detection.provider,
      boardId: attempt.detection.boardId,
    });
  }

  const positive: string[] = [];
  for (const control of POSITIVE_CONTROLS) {
    const { fetcher } = makeFetcher({
      pages: { "/": control.homepage },
      boards: new Set([`${control.expectedProvider}:${control.expectedBoardId.toLowerCase()}`]),
    });
    const attempt = await classifyCanonicalDiscoveryAttempt({
      websiteUrl: control.websiteUrl,
      normalizedDomain: control.domain,
      companyName: control.companyName,
    }, fetcher, { allowActivation: true, now: "2026-09-16T00:00:00.000Z" });
    assert.equal(attempt.activatedEligible, true, control.id);
    assert.equal(attempt.detection?.provider, control.expectedProvider, control.id);
    assert.equal(attempt.detection?.boardId, control.expectedBoardId, control.id);
    assert.equal(attempt.detection?.careersUrl, control.expectedCareersUrl, control.id);
    positive.push(`${control.expectedProvider}:${control.expectedBoardId}`);
  }

  const recoveredRate = recovered.length / FROZEN_MISS_COHORT.length;
  assert.ok(recovered.length >= 5, `need at least 5 recoveries, got ${recovered.length}`);
  assert.ok(recoveredRate >= 0.25, `need at least 25% recovery, got ${recoveredRate}`);
  const identities = recovered.map((row) => `${row.provider}:${row.boardId}`).join(",");
  console.log(
    `cohort=${FROZEN_MISS_COHORT.length} baseline_misses=${FROZEN_MISS_COHORT.length} recovered=${recovered.length} identities=${identities} positive_controls=${positive.length}`
  );
});

test("detect-yield fail-closed: incomplete payload, ambiguity, and unsupported host", async () => {
  const incompleteRequested: string[] = [];
  const incomplete = makeFetcher({
    pages: { "/": '<iframe src="https://boards.greenhouse.io/embed/job_board?for=incompleteco"></iframe>' },
    payloadKind: "incomplete",
    requested: incompleteRequested,
    boards: new Set(["greenhouse:incompleteco"]),
  });
  const incompleteAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://incompleteco.example/",
    normalizedDomain: "incompleteco.example",
    companyName: "Incomplete Co",
  }, incomplete.fetcher, { allowActivation: true });
  assert.equal(incompleteAttempt.activatedEligible, false);
  assert.equal(incompleteAttempt.lastOutcome, "canonical_fetch_failed");
  assert.match(incompleteAttempt.lastError || "", /incomplete payload/i);
  assert.equal(incompleteAttempt.queueStatus, "needs_review");

  const ambiguousRequested: string[] = [];
  const ambiguous = makeFetcher({
    pages: {
      "/": `
        <a href="https://jobs.lever.co/ambigco/role-1">Engineering</a>
        <a href="https://jobs.ashbyhq.com/otherco/role-2">Partner jobs</a>
      `,
    },
    requested: ambiguousRequested,
    boards: new Set(["lever:ambigco", "ashby:otherco"]),
  });
  const ambiguousAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://ambigco.example/",
    normalizedDomain: "ambigco.example",
    companyName: "Ambig Co",
  }, ambiguous.fetcher, { allowActivation: true });
  assert.equal(ambiguousAttempt.activatedEligible, false);
  assert.equal(ambiguousAttempt.lastError, "multiple_canonical_ats_candidates");
  assert.equal(ambiguousAttempt.lastOutcome, "ambiguous");
  assert.equal(ambiguousAttempt.queueStatus, "needs_review");

  const unsupportedRequested: string[] = [];
  const unsupported = makeFetcher({
    pages: {
      "/": '<a href="https://careers.unknown-ats.test/acme/jobs">Jobs</a>',
    },
    requested: unsupportedRequested,
    boards: new Set(),
  });
  const unsupportedAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://unsupportedco.example/",
    normalizedDomain: "unsupportedco.example",
    companyName: "Unsupported Co",
  }, unsupported.fetcher, { allowActivation: true });
  assert.equal(unsupportedAttempt.activatedEligible, false);
  assert.equal(unsupportedAttempt.lastError, "unsupported_external_career_system");
  assert.equal(unsupportedAttempt.lastOutcome, "unsupported");
  assert.equal(unsupportedAttempt.queueStatus, "unsupported");
  assert.equal(
    unsupportedRequested.some((url) => url.includes("unknown-ats.test")),
    false,
    "unsupported external hosts must not be fetched"
  );
});

test("detect-yield activation requires a complete US-eligible canonical board", async () => {
  const empty = makeFetcher({
    pages: { "/": '<a href="https://jobs.ashbyhq.com/emptyboard/job-1">Apply</a>' },
    payloadKind: "empty",
    boards: new Set(["ashby:emptyboard"]),
  });
  const emptyAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://emptyboard.example/",
    normalizedDomain: "emptyboard.example",
    companyName: "Empty Board",
  }, empty.fetcher, { allowActivation: true });
  assert.equal(emptyAttempt.activatedEligible, false);
  assert.equal(emptyAttempt.lastError, "no_verified_us_open_jobs");
  assert.equal(emptyAttempt.boardDetected, true);

  const nonus = makeFetcher({
    pages: { "/": '<a href="https://jobs.ashbyhq.com/nonusboard/job-1">Apply</a>' },
    payloadKind: "nonus",
    boards: new Set(["ashby:nonusboard"]),
  });
  const nonusAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://nonusboard.example/",
    normalizedDomain: "nonusboard.example",
    companyName: "Nonus Board",
  }, nonus.fetcher, { allowActivation: true });
  assert.equal(nonusAttempt.activatedEligible, false);
  assert.equal(nonusAttempt.lastError, "no_verified_us_open_jobs");

  const deferred = makeFetcher({
    pages: { "/": '<a href="https://jobs.ashbyhq.com/deferboard/job-1">Apply</a>' },
    boards: new Set(["ashby:deferboard"]),
  });
  const deferredAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://deferboard.example/",
    normalizedDomain: "deferboard.example",
    companyName: "Defer Board",
  }, deferred.fetcher, {
    allowActivation: false,
    now: "2026-09-16T00:00:00.000Z",
  });
  assert.equal(deferredAttempt.activatedEligible, true);
  assert.equal(deferredAttempt.queueStatus, "canonical_source_found");
  assert.equal(deferredAttempt.lastError, null);
  assert.ok((deferredAttempt.jobs.length) >= 1);
});

test("detect-yield collision and unsafe identifiers stay fail-closed", async () => {
  assert.equal(detectAtsFromLinks(["https://jobs.ashbyhq.com/%2Fadmin/role"]), null);
  assert.deepEqual(
    detectAtsCandidatesFromHtml(
      '<link href="https://cdn.example/app.css?for=acme">',
      "https://forparam.example/"
    ),
    []
  );
  const collision = makeFetcher({
    pages: {
      "/": `
        <iframe src="https://boards.greenhouse.io/embed/job_board?for=firstco"></iframe>
        <script src="https://jobs.ashbyhq.com/secondco/embed"></script>
      `,
    },
  });
  const collisionAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://collision.example/",
    normalizedDomain: "collision.example",
    companyName: "Collision",
  }, collision.fetcher, { allowActivation: true });
  assert.equal(collisionAttempt.activatedEligible, false);
  assert.equal(collisionAttempt.lastError, "multiple_canonical_ats_candidates");

  const unsafe = makeFetcher({
    pages: { "/": '<a href="https://jobs.ashbyhq.com/%2Fadmin/role">Apply</a>' },
    boards: new Set(),
  });
  const unsafeAttempt = await classifyCanonicalDiscoveryAttempt({
    websiteUrl: "https://unsafeid.example/",
    normalizedDomain: "unsafeid.example",
    companyName: "Unsafe Id",
  }, unsafe.fetcher, { allowActivation: true });
  assert.equal(unsafeAttempt.activatedEligible, false);
  assert.equal(unsafeAttempt.boardDetected, false);
  assert.equal(unsafeAttempt.queueStatus, "needs_review");
  assert.equal(unsafeAttempt.lastError, "canonical_ats_not_detected");
  assert.equal(unsafeAttempt.lastOutcome, "no_ats_detected");
});
