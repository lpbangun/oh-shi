import assert from "node:assert/strict";
import test from "node:test";
import { wikidataStartups } from "../lib/wikidata-startups";

const row = (item: string, label: string, website: string, extra: Record<string, string> = {}) => ({
  item: { value: `http://www.wikidata.org/entity/${item}` },
  itemLabel: { value: label },
  website: { value: website },
  inception: { value: "2017-01-01T00:00:00Z" },
  ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key, { value }])),
});

test("Wikidata rows become one startup per domain; subsidiaries, large and platform sites drop", () => {
  const { companies, dropped } = wikidataStartups([
    row("Q1", "Anduril Industries", "https://www.anduril.com/"),
    row("Q1", "Anduril Industries", "https://anduril.com"),
    row("Q2", "Q2", "https://unlabelled.example.com"),
    row("Q3", "Big Co", "https://bigco.com", { employees: "40000" }),
    row("Q4", "Child Co", "https://child.com", { parent: "http://www.wikidata.org/entity/Q9" }),
    row("Q5", "Only Social", "https://www.linkedin.com/company/only-social"),
    row("Q6", "Same Site", "https://anduril.com/careers"),
  ]);
  assert.deepEqual(companies.map((company) => [company.name, company.domain]), [["Anduril Industries", "anduril.com"]]);
  assert.deepEqual(dropped, { no_label: 1, bad_website: 0, platform_site: 1, subsidiary: 1, large: 1, duplicate_domain: 1 });
});
