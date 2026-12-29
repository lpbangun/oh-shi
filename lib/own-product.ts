/**
 * Logani, 28 Dec 2026: a company without investors is a startup too, when it
 * makes its own tech product and is still growing its team. Age does not decide.
 * This file tests that definition on the company's own open jobs. No AI.
 *
 * By hand on 28 Dec 2026, 298 companies that the older proofs left waiting and
 * that the rule had not seen: it kept 76, and about 9 of 10 of them were right.
 */
const FEW_WORDS = String.raw`(?:[\w’'&;,./+-]+ ){0,7}?`;
const PRODUCT_NOUN = String.raw`(?:platform|software|saas|apps?|operating system|robots?|robotics|autonomous \w+|drones?|sensors?|chips?|semiconductors?|satellites?|spacecraft|aircraft|vehicles|batter(?:y|ies)|reactors?|database|apis?|marketplace|devices?|infrastructure for|hardware|ai (?:assistant|agents?|models?|system|tool)|technology (?:company|platform)|tech company|tools for|games?|protocol)`;
const OWN_PRODUCT = new RegExp([
  String.raw`\b(?:our|the company['’]s) ${FEW_WORDS}(?:platform|software|saas|products?|app|technology|robots?|devices?|system|marketplace|api|hardware|aircraft|satellites?)\b(?! (?:team|teams|stack|partners?|manager|roadmap))`,
  String.raw`\b(?:is|are|as|became|become|building|builds?|develops?|developing|designs?|created?|creating|makes?|pioneer(?:s|ing)?|offers?|provides?|powers?|delivers?|operates?|through|behind|with) (?:an?|the|its|our|world['’]s|new|next[- ]generation|ai|advanced|full-size)\b ${FEW_WORDS}${PRODUCT_NOUN}\b`,
  String.raw`\b(?:software|saas|fintech|health-?tech|govtech|robotics|deep[- ]tech|ai|cybersecurity|semiconductor|technology|medical device|edtech|insurtech) (?:company|companies|leader|provider)\b`,
].join("|"), "i");
/** The sentence is about the applicant or the benefits. */
const ABOUT_APPLICANT = /\b(?:you|your|experience|years|benefits|insurance|401)\b/i;

/** Sells hours, contracts or money, not a product. */
const SELLS_SERVICES = /\b(?:professional services|consultancy|consulting (?:firm|company|partner)|managed (?:\w+ )?services? (?:provider|company|partner)|\(mssp\)|(?:services|solutions) (?:firm|integrator)|technology-enabled managed|value[- ]added reseller|services (?:partner|company)|mission partners?|federal (?:agencies|customers|clients|contract\w*|sectors?)|government (?:contract\w*|customers|clients)|prime contract\w*|small business (?:committed|providing|bringing|loans|financing|funding)|(?:service-disabled|veteran|woman|minority)[- ,]+(?:veteran-)?owned|(?:media|marketing|creative|digital|advertising|pr) agency|brokerage|trading (?:firm|group)|proprietary trading|hedge fund|passion for trading|investment (?:management )?firm|merchant cash|working capital|factoring|market[- ]mak(?:er|ing) firm|law firm)\b/i;
const SAYS_WHO = /\b(?:we|our|us|(?:is|are|as) an?)\b/i;
const NOT_OUR_SERVICE = /\b(?:you|your|experience|clients? such|including|customers? (?:in|include)|for|help\w*|serv(?:e|es|ing)|years|partners? with|background|401|agenc(?:y|ies) (?:to|and recruit))\b/i;

/** On a stock exchange, owned by another company, or a non-profit. */
const NOT_A_STARTUP = /\b(?:nyse|nasdaq|tsx|lse|ftse|otc)(?:[:)\s]|-\d)|\bpublicly[- ]traded company|\b(?:is|as) a public company|\b(?:is|are|as) (?:an? )?(?:[\w-]+ ){0,4}(?:subsidiary|division) of|\b(?:is|are|as) an? (?:[\w()-]+,? ){0,4}(?:non-?profit|501\(c\))|\bresearch institute\b/i;
/** The capital letter counts here ("part of Google", not "part of something"). */
const PART_OF = /\b(?:is|are) (?:proudly )?part of (?!The\b)[A-Z]/;

const GROWS = /\b(?:(?:fast|rapidly|quickly)[- ]?(?:growing|scaling)|high[- ]growth|hyper[- ]?growth|growing (?:team|company|startup|business|quickly|rapidly|fast)|grow(?:ing)? our team|we(?:['’]re| are) (?:growing|scaling|expanding|hiring)|scale(?:-|\s)?up|rapid growth|growth[- ]stage|early[- ]stage|small(?:,| but) \w+ team|expand(?:ing)? (?:our|the) team|join our growing|next (?:phase|stage|chapter) of (?:our )?growth|continue[sd]? to (?:grow|scale|expand))/i;

export type ProductProof = { jobs: number; product: number; services: number; notStartup: number; growing: number; recentJobs: number };

/** A job that was published in this time shows that the team still grows. */
export const GROWING_DAYS = 60;

function plain(text: string) {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^>]+>|&(?:nbsp|amp|#160);/g, " ").replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, " ").slice(0, 7000);
}

export function productProof(name: string, jobs: Array<{ description: string; publishedAt?: string | null }>, now = new Date()): ProductProof {
  const own = name.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ")[0] || "";
  const since = now.getTime() - GROWING_DAYS * 86_400_000;
  const count = { product: 0, services: 0, notStartup: 0, growing: 0, recentJobs: 0 };
  for (const job of jobs) {
    const text = plain(job.description || "");
    const lines = text.split(/(?<=[.!?])\s+/);
    if (lines.some((line) => (/\b(?:we|our|us)\b/i.test(line) || own.length > 2 && line.toLowerCase().includes(own)) && !ABOUT_APPLICANT.test(line) && OWN_PRODUCT.test(line))) count.product += 1;
    if (lines.some((line) => SELLS_SERVICES.test(line) && SAYS_WHO.test(line) && !NOT_OUR_SERVICE.test(line))) count.services += 1;
    if (NOT_A_STARTUP.test(text) || PART_OF.test(text)) count.notStartup += 1;
    if (GROWS.test(text)) count.growing += 1;
    if (job.publishedAt && Date.parse(job.publishedAt) >= since) count.recentJobs += 1;
  }
  const part = (value: number) => (jobs.length ? value / jobs.length : 0);
  return { jobs: jobs.length, product: part(count.product), services: part(count.services), notStartup: part(count.notStartup), growing: part(count.growing), recentJobs: count.recentJobs };
}

/** Own tech product, and a team that still grows: 3 open jobs or more, 2 of them new, and the texts say so. */
export function makesOwnProductAndGrows(proof: ProductProof | undefined) {
  return Boolean(proof && proof.jobs >= 3 && proof.recentJobs >= 2 && proof.product >= 0.3 && proof.growing >= 0.2 && proof.services < 0.3 && proof.notStartup < 0.3);
}
