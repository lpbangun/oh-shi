/**
 * Known-good examples for the source health check. A check passes when ANY
 * listed example still works, so one company closing its board does not page
 * anyone. When a whole list goes red, first check whether the companies simply
 * stopped hiring (open the board URL), then replace them.
 *
 * The health run also adds "dynamic" canaries it finds itself (a hiring YC
 * company, a board linked in the latest HN hiring thread), so a stale list
 * here is reported as a warning, not a failure, when the dynamic one passes.
 */
import type { CompanyIdentity } from "./registry";

const company = (name: string, domain: string, extra: Partial<CompanyIdentity> = {}): CompanyIdentity => ({
  name, domain, websiteUrl: `https://${domain}/`, ...extra,
});

export const CANARIES: Record<string, CompanyIdentity[]> = {
  // Picked from the Dec 18 coverage run: careers links readable without JS.
  "site-crawl": [
    company("Nira Energy", "niraenergy.com"),
    company("FleetWorks", "fleetworks.ai"),
    company("Nango", "nango.dev"),
    company("Numeral", "numeral.com"),
  ],
  "ats-slug": [
    company("Ramp", "ramp.com"),
    company("Stripe", "stripe.com"),
    company("Plaid", "plaid.com"),
    company("Sphere", "getsphere.com"),
  ],
  "yc-jobs": [
    company("Posthog", "posthog.com", { ycSlug: "posthog" }),
    company("Supabase", "supabase.com", { ycSlug: "supabase" }),
    company("Fleetworks", "fleetworks.ai", { ycSlug: "fleetworks" }),
  ],
  "hn-hiring": [
    company("Nango", "nango.dev"),
    company("Modal", "modal.com"),
    company("Fly.io", "fly.io"),
  ],
  "treg-job-index": [
    company("Ramp", "ramp.com"),
  ],
  render: [
    company("Ramp", "ramp.com"),
  ],
  // Found only by the page reader in the 2026-12-22 test (careers page links its Ashby board).
  "page-reader": [
    company("Ember", "embercopilot.ai"),
  ],
};

/**
 * Feed parsers, checked directly against a board id. Several per provider
 * because any one employer can stop hiring or switch ATS.
 */
export const FEED_CANARIES: Record<string, string[]> = {
  greenhouse: ["stripe", "airbnb", "discord", "figma"],
  lever: ["plaid", "palantir", "netflix"],
  ashby: ["ramp", "linear", "notion", "openai"],
  workable: ["huggingface", "workable"],
  recruitee: ["recruitee", "bunq"],
  personio: ["personio.jobs.personio.de"],
  smartrecruiters: ["Visa", "BoschGroup"],
  gem: ["aviary", "converge", "paces", "gem"],
  rippling: ["dynamo-ai", "rippling"],
  breezy: ["breezy", "kinsta"],
  bamboohr: ["bamboohr", "bamboo"],
};
