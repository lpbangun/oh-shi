import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyRole,
  isUsEligible,
  normalizeCanonicalJobDescription,
  retainCanonicalPostingBody,
  summarizeCanonicalJob,
} from "../lib/job-normalization";
import { normalizeSector, SECTOR_TAXONOMY } from "../lib/types";

test("role classification covers the core startup hiring lanes", () => {
  assert.equal(classifyRole("People Operations Associate"), "People operations");
  assert.equal(classifyRole("Recruiting Coordinator"), "People operations");
  assert.equal(classifyRole("GTM Strategy Lead"), "GTM");
  assert.equal(classifyRole("Chief of Staff"), "Operations");
  assert.equal(classifyRole("Scientific Evals"), "Data and research");
  assert.equal(classifyRole("Full Stack Engineer"), "Engineering");
  assert.equal(classifyRole("Product Designer"), "Product");
  assert.equal(classifyRole("Office Barista"), "Other");
});

test("industry normalization distinguishes common startup categories", () => {
  const cases: Array<[string, string]> = [
    ["AI / ML", "Artificial Intelligence"],
    ["SaaS / Enterprise", "Enterprise Software"],
    ["FinTech / Payments", "Financial Technology"],
    ["Biotech / Genomics", "Biotechnology & Life Sciences"],
    ["Healthcare / Clinical AI", "Healthcare"],
    ["Climate tech / Carbon", "Climate & Energy"],
    ["PropTech / Property management", "Real Estate"],
    ["Media / Entertainment", "Media & Entertainment"],
    ["Hardware / Robotics", "Hardware & Robotics"],
  ];

  for (const [industry, expected] of cases) {
    assert.equal(normalizeSector(industry), expected, industry);
    assert.ok(SECTOR_TAXONOMY.includes(expected as (typeof SECTOR_TAXONOMY)[number]));
  }
});

test("specific compound labels win over generic AI or software signals", () => {
  assert.equal(normalizeSector("AI / Developer tools"), "Developer Tools");
  assert.equal(normalizeSector("AI / Financial technology"), "Financial Technology");
  assert.equal(normalizeSector("AI / Biotech"), "Biotechnology & Life Sciences");
  assert.equal(normalizeSector("AI / Robotics"), "Hardware & Robotics");
  assert.equal(normalizeSector("AI / Scientific research"), "Science & Research");
  assert.equal(normalizeSector("AI / Precision medicine"), "Healthcare");
});

test("context reclassification is limited to missing or placeholder industries", () => {
  assert.equal(
    normalizeSector("Not published", { name: "Northstar Robotics" }),
    "Hardware & Robotics"
  );
  assert.equal(
    normalizeSector("Other", { name: "Acme AI", description: "Builds machine learning systems." }),
    "Artificial Intelligence"
  );
  assert.equal(
    normalizeSector("Unknown emerging category", { name: "Acme AI" }),
    "Other"
  );
  assert.equal(
    normalizeSector("Not published", { name: "Unknown Startup", description: "A technology company." }),
    "Other"
  );
});

test("context matcher uses high-confidence company domains without guessing unknown brands", () => {
  const cases: Array<[string, string, string]> = [
    ["Method Financial", "methodfi.com", "Financial Technology"],
    ["Instawork", "instawork.com", "Human Resources"],
    ["Firecrawl", "firecrawl.dev", "Developer Tools"],
    ["Carrot Fertility", "get-carrot.com", "Healthcare"],
    ["Heart Aerospace", "heartaerospace.com", "Hardware & Robotics"],
    ["Flexport", "flexport.com", "Logistics & Mobility"],
    ["Gusto", "gusto.com", "Human Resources"],
    ["Unknown Startup", "unknown.example", "Other"],
  ];

  for (const [name, domain, expected] of cases) {
    assert.equal(normalizeSector("Other", { name, domain }), expected, `${name} / ${domain}`);
  }
});

test("U.S. eligibility accepts explicit U.S. and remote signals", () => {
  assert.equal(
    isUsEligible({
      title: "Operator",
      address: { postalAddress: { addressCountry: "United States" } },
    }),
    true
  );
  assert.equal(isUsEligible({ title: "Operator", location: "New York City" }), true);
  assert.equal(isUsEligible({ title: "Operator", location: "Remote", isRemote: true }), true);
  assert.equal(isUsEligible({ title: "Operator", location: "London, UK" }), false);
});

test("canonical summaries are normalized and bounded", () => {
  const summary = summarizeCanonicalJob({
    title: "Operator",
    descriptionPlain: `  Build   systems.\n\n${"A".repeat(400)}  `,
  });
  assert.ok(summary.startsWith("Build systems."));
  assert.equal(summary.length, 220);
  const description = normalizeCanonicalJobDescription({
    title: "Operator",
    descriptionPlain: `  Build   systems.\n\n${"A".repeat(400)}  `,
  });
  assert.ok(description.length > summary.length);
  assert.ok(description.endsWith("A".repeat(400)));
  assert.equal(
    summarizeCanonicalJob({ title: "Operator" }),
    "Canonical posting for Operator."
  );
});

test("empty later snapshots keep the last stored posting body", () => {
  const stored = {
    description: "Build the hiring intelligence board.",
    summary: "Build the hiring intelligence board.",
  };
  const omitted = retainCanonicalPostingBody(
    { description: "", summary: "Canonical posting for Engineer." },
    stored
  );
  assert.equal(omitted.description, stored.description);
  assert.equal(omitted.summary, stored.summary);

  const whitespace = retainCanonicalPostingBody(
    { description: "   ", summary: "Canonical posting for Engineer." },
    stored
  );
  assert.equal(whitespace.description, stored.description);

  const revised = retainCanonicalPostingBody(
    { description: "New canonical posting body.", summary: "New canonical posting body." },
    stored
  );
  assert.equal(revised.description, "New canonical posting body.");
  assert.equal(
    retainCanonicalPostingBody(
      { description: "", summary: "Canonical posting for Engineer." },
      { description: null, summary: "Canonical posting for Engineer." }
    ).description,
    ""
  );
});

test("Canada roles are kept and every role gets a US / remote-US / Canada market label", async () => {
  const { isNorthAmericaEligible, jobMarket } = await import("../lib/job-normalization");
  assert.equal(isNorthAmericaEligible({ title: "Engineer", location: "Toronto, ON" }), true);
  assert.equal(isNorthAmericaEligible({ title: "Engineer", location: "Remote - Canada", isRemote: true }), true);
  assert.equal(isNorthAmericaEligible({
    title: "Engineer", location: "Head office", address: { postalAddress: { addressCountry: "CA" } },
  }), true);
  assert.equal(isNorthAmericaEligible({ title: "Engineer", location: "London, UK" }), false);
  assert.equal(isNorthAmericaEligible({ title: "Engineer", location: "Berlin", isRemote: true }), false);
  assert.equal(jobMarket({ location: "San Francisco, CA", remoteStatus: "On-site" }), "us");
  assert.equal(jobMarket({ location: "Remote (US)", remoteStatus: "Remote" }), "remote_us");
  assert.equal(jobMarket({ location: "Vancouver, BC", remoteStatus: "Hybrid" }), "canada");
  assert.equal(jobMarket({ location: "Remote - Canada", remoteStatus: "Remote" }), "remote_canada");
  assert.equal(jobMarket({ location: "New York; Toronto", remoteStatus: "Hybrid" }), "us_and_canada");
  assert.equal(jobMarket({ location: "Remote", remoteStatus: "Remote" }), "remote");
  assert.equal(jobMarket({ location: "London, UK", remoteStatus: "On-site" }), "other");
});
