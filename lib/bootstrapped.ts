/**
 * Companies that say in their own words that they grew without investors (read by hand, 30 Dec 2026).
 * "We know of no raise" is no proof: such a company never goes in this list. A company that says it was
 * bootstrapped before it raised money, or whose shares a fund bought, stays out too.
 * To add one: its line here, and a file in scripts/sql/once/ for a company that is on the site already.
 */
export const BOOTSTRAPPED_STAGE = "Bootstrapped";

/** Domain, the page that says it, and what it says in short. */
export const BOOTSTRAPPED: ReadonlyArray<readonly [domain: string, evidence: string, says: string]> = [
  ["searchapi.io", "https://jobs.ashbyhq.com/searchapi", "a lean, profitable, bootstrapped team"],
  ["surgehq.ai", "https://jobs.ashbyhq.com/surge-ai", "a profitable business from day one, no venture funding"],
  ["tremendous.com", "https://tremendous.com/fundraising-history", "no outside investment; bought out its first investors in 2013"],
  ["tldr.tech", "https://jobs.ashbyhq.com/tldr.tech", "bootstrapped, profitable"],
  ["easyllama.com", "https://jobs.ashbyhq.com/easyllama.com", "proudly bootstrapped"],
  ["liftoffrank.com", "https://jobs.ashbyhq.com/liftoffrank", "fully bootstrapped"],
  ["almedia.co", "https://jobs.ashbyhq.com/almedia", "bootstrapped and profitable from day one"],
  ["close.com", "https://jobs.ashbyhq.com/close", "bootstrapped and profitable"],
  ["heliosx.com", "https://job-boards.greenhouse.io/heliosx", "grown without external funding"],
  ["jobscan.co", "https://jobs.lever.co/jobscan-2", "100% self-funded"],
  ["airapps.com", "https://jobs.ashbyhq.com/airapps", "remained self-funded"],
  ["junior.ai", "https://jobs.ashbyhq.com/junior", "profitable and bootstrapped"],
  ["ahrefs.com", "https://job-boards.greenhouse.io/ahrefsjobs", "bootstrapped, no investors"],
  ["nextpatient.co", "https://jobs.ashbyhq.com/nextpatient", "smaller by choice, and self-funded"],
  ["idealsvdr.com", "https://jobs.ashbyhq.com/ideals", "a profitable, bootstrapped SaaS company"],
  ["whippy.ai", "https://jobs.ashbyhq.com/whippy", "bootstrapped and profitable"],
  ["midjourney.com", "https://jobs.ashbyhq.com/midjourney", "a small, self-funded team"],
  ["imagine.art", "https://jobs.ashbyhq.com/imagineart", "zero outside funding"],
];

const DOMAINS = new Set(BOOTSTRAPPED.map(([domain]) => domain));
export const isBootstrapped = (domain: string) => DOMAINS.has(domain.toLowerCase());
