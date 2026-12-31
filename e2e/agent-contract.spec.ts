import { expect, test } from "@playwright/test";

type IntelligencePayload<T> = {
  schema_version: string;
  data_as_of: string;
  view: string;
  applied_filters: Record<string, unknown>;
  page: {
    limit: number;
    returned: number;
    next_cursor: string | null;
    total: number;
  };
  data: T[];
};

test.describe("unified agent contract", () => {
  test("visa, citizenship, experience and exclusion filters answer over REST and MCP", async ({ request }) => {
    const denied = await request.post("/api/internal/requirements-backfill", { data: {} });
    expect(denied.status()).toBe(401);
    const filled = await request.post("/api/internal/requirements-backfill", {
      data: { limit: 500 },
      headers: { authorization: `Bearer ${process.env.INGEST_TOKEN || "e2e-local-token"}` },
    });
    expect(filled.status()).toBe(200);

    const all = await (await request.get("/api/v1/intelligence?view=jobs&limit=5")).json();
    expect(all.data[0].visaSponsorship).toMatch(/^(offered|limited|not_offered|not_stated)$/);
    const company = all.data[0].company;
    const rules = `hide_no_sponsorship=true&hide_us_persons_only=true&max_years=50&sort=posted&exclude_companies=${encodeURIComponent(`${company.name},No Such Company`)}`;
    const response = await request.get(`/api/v1/intelligence?view=jobs&limit=100&${rules}`);
    expect(response.status()).toBe(200);
    const kept = await response.json();
    expect(kept.page.total).toBeGreaterThan(0);
    expect(kept.page.total).toBeLessThan(all.page.total);
    expect(kept.data.some((job: { companyId: string }) => job.companyId === company.id)).toBe(false);
    expect(kept.unknown_excluded_companies).toEqual(["No Such Company"]);
    expect((await request.get("/api/v1/intelligence?view=jobs&visa=maybe")).status()).toBe(400);

    const short = await (await request.get("/api/v1/intelligence?view=jobs&format=short&posted_within_days=0&limit=5")).json();
    expect(short.jobs).toHaveLength(5);
    expect(short.next_offset).toBe(5);
    expect(JSON.stringify(short).length).toBeLessThan(6_000);
    expect(short.jobs[0]).not.toHaveProperty("description");

    const reply = await (await request.post("/api/mcp", { data: {
      jsonrpc: "2.0", id: 1, method: "tools/call",
      params: { name: "search_jobs", arguments: { posted_within_days: 0, hide_no_sponsorship: true, max_years: 50, exclude_companies: [company.name] } },
    } })).json();
    const answer = JSON.parse(reply.result.content[0].text);
    expect(answer.total).toBeGreaterThan(0);
    expect(answer.jobs[0]).toHaveProperty("visa_sponsorship");
    expect(answer.jobs[0]).toHaveProperty("posted_days_ago");
  });

  test("change feed is bounded, replayable, tuple-ordered, and expires stale checkpoints", async ({ request }) => {
    const firstResponse = await request.get("/api/v1/changes?limit=2");
    expect(firstResponse.status()).toBe(200);
    const first = await firstResponse.json();
    expect(first.data.length).toBeLessThanOrEqual(2);
    expect(first.page.limit).toBe(2);
    expect(first.page.next_cursor).toBeTruthy();
    const firstTuples = first.data.map((event: { occurredAt: string; id: string }) =>
      `${event.occurredAt}\u0000${event.id}`
    );
    expect(firstTuples).toEqual([...firstTuples].sort());

    const nextUrl = `/api/v1/changes?limit=2&cursor=${encodeURIComponent(first.page.next_cursor)}`;
    const [nextResponse, replayResponse] = await Promise.all([
      request.get(nextUrl),
      request.get(nextUrl),
    ]);
    expect(nextResponse.status()).toBe(200);
    expect(replayResponse.status()).toBe(200);
    const next = await nextResponse.json();
    const replay = await replayResponse.json();
    expect(replay.data).toEqual(next.data);
    expect(next.data.some((event: { id: string }) =>
      first.data.some((prior: { id: string }) => prior.id === event.id)
    )).toBe(false);

    const expired = `v1.${Buffer.from(JSON.stringify({
      t: "1970-01-01T00:00:00.000Z",
      i: "",
    })).toString("base64url")}`;
    const expiredResponse = await request.get(
      `/api/v1/changes?cursor=${encodeURIComponent(expired)}`
    );
    expect(expiredResponse.status()).toBe(410);
    expect((await expiredResponse.json()).error).toBe("checkpoint_expired");
  });

  test("default job APIs share the company-diverse order", async ({ request }) => {
    const compatibilityResponse = await request.get("/api/v1/jobs");
    expect(compatibilityResponse.status()).toBe(200);
    const compatibility = (await compatibilityResponse.json()) as {
      data: Array<{ id: string; companyId: string }>;
    };
    const intelligenceResponse = await request.get(
      "/api/v1/intelligence?view=jobs&limit=8"
    );
    expect(intelligenceResponse.status()).toBe(200);
    const intelligence =
      (await intelligenceResponse.json()) as IntelligencePayload<{
        id: string;
        companyId: string;
      }>;

    expect(compatibility.data.slice(0, 8).map((job) => job.id)).toEqual(
      intelligence.data.map((job) => job.id)
    );
    expect(
      new Set(compatibility.data.slice(0, 4).map((job) => job.companyId)).size
    ).toBe(4);
  });

  test("compatibility endpoints fail closed on invalid pagination and booleans", async ({ request }) => {
    for (const path of [
      "/api/v1/jobs?cursor=v2.jobs.9999999",
      "/api/v1/jobs?include_closed=bogus",
      "/api/v1/jobs?cursor=v2.jobs.100&offset=100",
      "/api/v1/changes?after=",
      "/api/v1/changes?after=2026-07-01",
    ]) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(400);
      expect((await response.json()).error, path).toBe("invalid_request");
    }
  });

  test("capabilities and llms.txt expose one deterministic entrypoint", async ({
    request,
  }) => {
    const capabilities = await request.get("/api/v1/intelligence");
    expect(capabilities.status()).toBe(200);
    const payload = await capabilities.json();
    expect(payload.data.preferred_entrypoint).toBe("/api/v1/intelligence");
    expect(Object.keys(payload.data.views).sort()).toEqual([
      "companies",
      "jobs",
      "movements",
      "sectors",
    ]);
    expect(payload.data.views.jobs.filter_values.role_family.canonical).toContain(
      "People operations"
    );
    expect(payload.data.views.jobs.filter_values.role_family.aliases.people).toBe(
      "People operations"
    );

    const instructions = await request.get("/llms.txt");
    expect(await instructions.text()).toContain(
      "/api/v1/intelligence?view=movements"
    );
  });

  test("company pagination is capped, gap-free, and receipts reconcile", async ({
    request,
  }) => {
    const firstResponse = await request.get(
      "/api/v1/intelligence?view=companies"
    );
    expect(firstResponse.status()).toBe(200);
    const first =
      (await firstResponse.json()) as IntelligencePayload<{
        id: string;
        hiringScore: number;
        evidenceConfidence: number;
        signal: {
          value: number;
          components: Array<{ points: number; max: number }>;
        };
        confidence: {
          value: number;
          components: Array<{ points: number; max: number }>;
        };
      }>;
    expect(first.page.limit).toBe(10);
    expect(first.data).toHaveLength(10);
    expect(first.page.next_cursor).not.toBeNull();

    for (const company of first.data) {
      expect(company.signal.value).toBe(company.hiringScore);
      expect(company.confidence.value).toBe(company.evidenceConfidence);
      for (const receipt of [company.signal, company.confidence]) {
        expect(
          Math.round(
            receipt.components.reduce(
              (sum, component) => sum + component.points,
              0
            ) * 100
          ) / 100
        ).toBe(receipt.value);
        expect(
          receipt.components.every(
            (component) =>
              component.points >= 0 && component.points <= component.max
          )
        ).toBe(true);
      }
    }

    const secondResponse = await request.get(
      `/api/v1/intelligence?view=companies&cursor=${encodeURIComponent(
        first.page.next_cursor as string
      )}`
    );
    const second =
      (await secondResponse.json()) as IntelligencePayload<{ id: string }>;
    expect(second.data.length).toBeGreaterThan(0);
    expect(second.data.length).toBeLessThanOrEqual(10);
    const firstIds = new Set(first.data.map((company) => company.id));
    expect(second.data.some((company) => firstIds.has(company.id))).toBe(false);
  });

  test("documented filters apply and invalid filters fail closed", async ({
    request,
  }) => {
    const jobsResponse = await request.get(
      "/api/v1/intelligence?view=jobs&role_family=Operations&remote_status=Remote"
    );
    const jobs =
      (await jobsResponse.json()) as IntelligencePayload<{
        roleFamily: string;
        remoteStatus: string;
      }>;
    expect(jobsResponse.status()).toBe(200);
    expect(jobs.data.length).toBeGreaterThan(0);
    expect(
      jobs.data.every(
        (job) =>
          job.roleFamily.includes("Operations") &&
          job.remoteStatus.includes("Remote")
      )
    ).toBe(true);

    const [canonicalResponse, peopleResponse, underscoredResponse] = await Promise.all([
      request.get("/api/v1/intelligence?view=jobs&role_family=People%20operations&limit=100"),
      request.get("/api/v1/intelligence?view=jobs&role_family=people&limit=100"),
      request.get("/api/v1/intelligence?view=jobs&role_family=people_operations&limit=100"),
    ]);
    for (const response of [canonicalResponse, peopleResponse, underscoredResponse]) {
      expect(response.status()).toBe(200);
    }
    const canonicalPeople = await canonicalResponse.json();
    const peopleAlias = await peopleResponse.json();
    const underscoredAlias = await underscoredResponse.json();
    expect(peopleAlias.applied_filters.role_family).toBe("People operations");
    expect(underscoredAlias.applied_filters.role_family).toBe("People operations");
    expect(peopleAlias.page.total).toBe(canonicalPeople.page.total);
    expect(underscoredAlias.data).toEqual(canonicalPeople.data);

    const invalidRole = await request.get(
      "/api/v1/intelligence?view=jobs&role_family=bogus"
    );
    expect(invalidRole.status()).toBe(400);
    expect((await invalidRole.json()).message).toContain("role_family must be one of");

    // Confidence intentionally decays with verification age, so derive a
    // stable filter threshold from the current public data instead of baking
    // in a value that inevitably ages out.
    const companiesResponse = await request.get(
      "/api/v1/intelligence?view=companies&limit=100"
    );
    const companies =
      (await companiesResponse.json()) as IntelligencePayload<{
        sector: string;
        evidenceConfidence: number;
      }>;
    expect(companiesResponse.status()).toBe(200);
    const target = companies.data.reduce((best, company) =>
      company.evidenceConfidence > best.evidenceConfidence ? company : best
    );
    const confidenceResponse = await request.get(
      `/api/v1/intelligence?view=companies&sector=${encodeURIComponent(target.sector)}` +
      `&min_confidence=${target.evidenceConfidence}`
    );
    const confidence =
      (await confidenceResponse.json()) as IntelligencePayload<{
        sector: string;
        evidenceConfidence: number;
      }>;
    expect(confidenceResponse.status()).toBe(200);
    expect(confidence.data.length).toBeGreaterThan(0);
    expect(
      confidence.data.every(
        (company) =>
          company.sector === target.sector &&
          company.evidenceConfidence >= target.evidenceConfidence
      )
    ).toBe(true);

    const invalid = await request.get(
      "/api/v1/intelligence?view=jobs&industry=AI"
    );
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).error).toBe("invalid_request");
  });

  test("max_pay and stage=Bootstrapped filters are documented and applied", async ({ request }) => {
    const capabilities = await (await request.get("/api/v1/intelligence")).json();
    expect(capabilities.data.views.jobs.filters).toContain("max_pay");
    expect(JSON.stringify(capabilities.data.views.jobs.filter_values)).toContain(
      "Bootstrapped (only companies that say so themselves)"
    );

    const response = await request.get(
      "/api/v1/intelligence?view=jobs&min_pay=100&max_pay=160&posted_within_days=0&limit=100"
    );
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.applied_filters.min_pay).toBe("100");
    expect(payload.applied_filters.max_pay).toBe("160");

    const invalid = await request.get(
      "/api/v1/intelligence?view=jobs&min_pay=200&max_pay=100"
    );
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).message).toContain("min_pay");

    const bootstrapped = await request.get(
      "/api/v1/intelligence?view=jobs&stage=Bootstrapped&posted_within_days=0&limit=100"
    );
    expect(bootstrapped.status()).toBe(200);
    const bootPayload = await bootstrapped.json();
    expect(bootPayload.applied_filters.stage).toBe("Bootstrapped");
    expect(
      bootPayload.data.every(
        (job: { company?: { stage?: string } }) =>
          job.company?.stage?.toLowerCase() === "bootstrapped"
      )
    ).toBe(true);
  });

  test("my_years and include_unstated filters are documented and applied", async ({ request }) => {
    const capabilities = await (await request.get("/api/v1/intelligence")).json();
    expect(capabilities.data.views.jobs.filters).toContain("my_years");
    expect(capabilities.data.views.jobs.filters).toContain("include_unstated");
    expect(capabilities.data.views.jobs.filters).not.toContain("min_years");
    expect(JSON.stringify(capabilities.data.views.jobs.filter_values.my_years)).toContain("0 to 10");
    expect(JSON.stringify(capabilities.data.views.jobs.filter_values.my_years)).toContain("those that ask for none first");

    const response = await request.get(
      "/api/v1/intelligence?view=jobs&my_years=3&include_unstated=true&posted_within_days=0&limit=100"
    );
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.applied_filters.my_years).toBe("3");
    expect(payload.applied_filters.include_unstated).toBe("true");
    expect(payload.unstated).toBeNull();
    expect(
      payload.data.every(
        (job: { minYearsExperience?: number | null }) =>
          job.minYearsExperience === null ||
          job.minYearsExperience === undefined ||
          (job.minYearsExperience >= 1 && job.minYearsExperience <= 3)
      )
    ).toBe(true);

    const invalid = await request.get("/api/v1/intelligence?view=jobs&my_years=11");
    expect(invalid.status()).toBe(400);
    expect((await invalid.json()).message).toContain("my_years");
    const both = await request.get("/api/v1/intelligence?view=jobs&my_years=3&max_years=5");
    expect(both.status()).toBe(400);
    expect((await both.json()).message).toBe("Use my_years or max_years, not both.");

    const short = await request.get(
      "/api/v1/intelligence?view=jobs&format=short&my_years=10&posted_within_days=0&limit=5"
    );
    expect(short.status()).toBe(200);
    expect(await short.json()).toHaveProperty("unstated");

    const tools = await (await request.post("/api/mcp", { data: {
      jsonrpc: "2.0", id: 1, method: "tools/list",
    } })).json();
    const searchTool = tools.result.tools.find((tool: { name: string }) => tool.name === "search_jobs");
    expect(searchTool.inputSchema.properties.my_years.minimum).toBe(0);
    expect(searchTool.inputSchema.properties.my_years.maximum).toBe(10);
    expect(searchTool.inputSchema.properties.my_years.description).toContain("0 to 10");
    expect(searchTool.inputSchema.properties.my_years.description).toContain("those that ask for none first");

    const skill = await (await request.get("/skill.md")).text();
    expect(skill).toContain("my_years");
    expect(skill).toContain("read it yourself");
  });

  test("natural-language job requests resolve into documented filters", async ({
    request,
  }) => {
    const response = await request.get(
      "/api/v1/intelligence?view=jobs&q=full-time%20engineering%20jobs%20in%20San%20Francisco&limit=100"
    );
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.applied_filters.role_family).toBe("Engineering");
    expect(payload.applied_filters.employment_type).toBe("Full time");
    expect(payload.applied_filters.location).toBe("San Francisco");
    expect(payload.page.total).toBeGreaterThan(0);
    expect(
      payload.data.every(
        (job: {
          roleFamily: string;
          employmentType: string;
          location: string;
        }) =>
          job.roleFamily === "Engineering" &&
          job.employmentType.replace(/[\s_-]/g, "").toLowerCase() === "fulltime" &&
          job.location.toLowerCase().includes("san francisco")
      )
    ).toBe(true);

    const structured = await request.get(
      "/api/v1/intelligence?view=jobs&employment_type=full-time&limit=100"
    );
    expect(structured.status()).toBe(200);
    const structuredPayload = await structured.json();
    expect(structuredPayload.applied_filters.employment_type).toBe("Full time");
    expect(structuredPayload.page.total).toBeGreaterThan(0);

    const capabilities = await request.get("/api/v1/intelligence");
    const capabilityPayload = await capabilities.json();
    expect(capabilityPayload.data.views.jobs.filters).toContain("employment_type");
    expect(capabilityPayload.data.views.jobs.natural_language).toContain("deterministic");

    const closedResponse = await request.get(
      "/api/v1/intelligence?view=jobs&q=closed%20engineering%20jobs&limit=100"
    );
    expect(closedResponse.status()).toBe(200);
    const closedPayload = await closedResponse.json();
    expect(closedPayload.applied_filters.status).toBe("verified_closed");
    expect(
      closedPayload.data.every((job: { status: string }) => job.status === "verified_closed")
    ).toBe(true);
  });

  test("job records give facts and the link, never the employer's text", async ({ request }) => {
    const response = await request.get(
      "/api/v1/intelligence?view=jobs&q=workplace&limit=1"
    );
    expect(response.status()).toBe(200);
    const payload = await response.json();
    expect(payload.data).toHaveLength(1);
    const job = payload.data[0];
    expect(job.descriptionUrl).toBe(job.canonicalUrl);
    expect(job.description).toBeNull();
    expect(job.descriptionAvailable).toBe(false);
    expect(job.summary).toContain(job.title);
    expect(Array.isArray(job.skills)).toBe(true);
  });

  test("market movements expose aggregates and standalone funding evidence", async ({
    request,
  }) => {
    const companyResponse = await request.get(
      "/api/v1/intelligence?view=movements&company=cognition"
    );
    const companyMovements =
      (await companyResponse.json()) as IntelligencePayload<{
        id: string;
        companySlug: string | null;
        evidenceCount: number;
        jobs: Array<{ id: string; canonicalUrl: string; sourceUrl: string }>;
      }>;
    expect(companyMovements.data.length).toBeGreaterThan(0);
    expect(
      companyMovements.data.every(
        (movement) =>
          movement.companySlug === "cognition" &&
          movement.evidenceCount === movement.jobs.length &&
          movement.jobs.every(
            (job) => job.id && job.canonicalUrl && job.sourceUrl
          )
      )
    ).toBe(true);

    const fundingResponse = await request.get(
      "/api/v1/intelligence?view=movements&type=funding&limit=10"
    );
    const funding =
      (await fundingResponse.json()) as IntelligencePayload<{
        type: string;
        sourceUrls: string[];
      }>;
    expect(funding.data.length).toBeGreaterThan(0);
    expect(
      funding.data.every(
        (movement) =>
          movement.type === "funding" && movement.sourceUrls.length > 0
      )
    ).toBe(true);
  });

  test("coverage totals reconcile with compatibility records", async ({ request }) => {
    const [coverageResponse, jobsResponse, signalsResponse, offBoardResponse] = await Promise.all([
      request.get("/api/v1/coverage"),
      request.get("/api/v1/jobs"),
      request.get("/api/v1/signals"),
      request.get("/api/v1/off-board-openings"),
    ]);
    expect(coverageResponse.status()).toBe(200);
    expect(jobsResponse.status()).toBe(200);
    expect(signalsResponse.status()).toBe(200);
    expect(offBoardResponse.status()).toBe(200);
    const coverage = await coverageResponse.json();
    const jobs = await jobsResponse.json();
    const signalPayload = await signalsResponse.json();
    const offBoardPayload = await offBoardResponse.json();
    const openJobs = jobs.data.filter(
      (job: { status: string }) => job.status === "verified_open"
    );
    expect(
      openJobs.every(
        (job: { provider?: string; sourceId?: string }) =>
          Boolean(job.provider) && Boolean(job.sourceId) && job.sourceId !== "legacy"
      )
    ).toBe(true);
    expect(coverage.data.verifiedOpenJobs).toBe(jobs.page.total);
    expect(
      new Set(openJobs.map((job: { companyId: string }) => job.companyId)).size
    ).toBeLessThanOrEqual(coverage.data.activeCompanies);
    expect(coverage.data.investors).toBeTruthy();
    expect(coverage.data.providers).toBeTruthy();
    expect(signalPayload.data.classification).toBe(
      "hiring_signal_not_verified_opening"
    );
    expect(coverage.data.activeHiringSignals).toBe(
      signalPayload.data.signals.length
    );
    expect(offBoardPayload.data.classification).toBe(
      "off_board_verified_opening"
    );
    expect(coverage.data.offBoardVerifiedOpenings).toBe(
      offBoardPayload.data.openings.length
    );
    expect(coverage.data.offBoardVerifiedCompanies).toBe(
      new Set(
        offBoardPayload.data.openings.map(
          (opening: { companyId: string }) => opening.companyId
        )
      ).size
    );
    expect(
      signalPayload.data.signals.every(
        (signal: { status: string; expiresAt: string }) =>
          signal.status === "active" &&
          Date.parse(signal.expiresAt) > Date.parse(signalPayload.generated_at)
      )
    ).toBe(true);
  });
});
