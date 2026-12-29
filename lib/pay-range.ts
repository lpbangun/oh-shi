/**
 * Pay ranges read from a posting. Pay is only ever quoted from the source:
 * a number needs a pay word near it, and nothing here is estimated.
 */

export type PayPeriod = "year" | "month" | "week" | "day" | "hour";
/** base salary or hourly rate; on-target earnings; total compensation; or not said. */
export type PayKind = "base" | "ote" | "total" | "stated";
export type PayRange = {
  min: number;
  max: number;
  currency: string;
  period: PayPeriod;
  kind: PayKind;
};

export const PAY_UNKNOWN = "See posting";

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
  minus: "-", pound: "£", euro: "€", dollar: "$",
};

function decodeEntities(value: string) {
  return value.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** Greenhouse bodies arrive as HTML that is itself entity-escaped. */
export function postingPlainText(source: string) {
  const value = source.slice(0, 200_000);
  return decodeEntities(decodeEntities(decodeEntities(value)).replace(/<[^<>]*>/g, " "))
    .replace(/\s+/g, " ")
    // Editors split numbers across tags: "$1 61 ,000", "$175 ,000".
    .replace(/(\d) ,(?=\d{3}\b)/g, "$1,")
    .replace(/([$€£]\d{1,2}) (\d{1,2}),(?=\d{3}\b)/g, "$1$2,")
    .trim();
}

const SYMBOL = String.raw`US\s?\$|CAD?\s?\$|C\$|USD\s?\$?|CAD\s?\$?|EUR\s?€?|GBP\s?£?|\$|€|£`;
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const CODE = String.raw`USD|CAD|EUR|GBP`;
const PER = String.raw`(?:\s?(?:\/|per |an? )\s?(?:hours?|hr|h|years?|yr|annum|months?|mo|weeks?|wk|days?)\b\.?)?`;
const RANGE = new RegExp(
  String.raw`(?:(?<![\d.,$])(${SYMBOL})|(?<![\w.,$]))\s?(${NUMBER})\s?(k)?\b(?:\s?(${CODE})\b)?${PER}` +
  String.raw`,?\s?(?:-|–|—|‑|−|~|\bto\b|\band\b)\s?` +
  String.raw`(${SYMBOL})?\s?(${NUMBER})\s?(?:([kmb])(?:illion|n)?\b)?(?![\d%])(?:\s?(${CODE})\b)?`,
  "gi"
);
const SINGLE = new RegExp(
  String.raw`(?<![\d.,$])(${SYMBOL})\s?(${NUMBER})\s?(?:([kmb])(?:illion|n)?\b)?(?![\d%])(?:\s?(${CODE})\b)?`,
  "gi"
);

const PAY_WORD = /\b(?:salar(?:y|ies)|compensation|pay|paid|pays|paying|base|OTE|on[- ]target|wages?|hourly|(?:monthly|weekly|daily) rate|annual(?:ly|ized)?|earnings|total (?:target )?cash|TTC|stipend of)\b/i;
const PAY_AFTER = /^\W{0,4}(?:(?:USD|CAD|EUR|GBP)\W{0,3})*(?:\/|per |an? )?\s?(?:hour|hr\b|year|yr\b|annum|annual|month|base|salary|OTE|on[- ]target|gross|DOE)/i;
// Money that is not this job's pay: deals, quotas, funding, perks.
const NOT_PAY_BEFORE = /\b(?:ACVs?|ARR|deals?|quotas?|revenue|contracts?(?! (?:role|position|basis|opportunity))|budgets?|spend|bonus(?:es)?|equity|raised|raising|funding|valuation|invest\w*|reimburse\w*|allowance|stipend|401\(?k|HSA|insurance|relocation|referral|grants?|savings|loans?|deductible|portfolio|assets|customers|transactions?|lifetime|coverage|budgeting)\b[^.;]{0,45}$/i;
const NOT_PAY_AFTER = /^[\s(+]{0,3}(?:(?:USD|CAD)[\s(+]{0,3})?(?:(?:\/|per |an? )(?:month|year|yr|mo|quarter)\s)?(?:in )?(?:annual |total |new |average |ad |media |paid )*(?:spend|ACV|ARR|MRR|TCV|deals?|quota|revenue|contracts?|budget|bonus|raised|funding|stipend|allowance|relocation|referral|sign[- ]on|signing|in equity|equity|RSU|worth of|of equity|grant|per person|per employee)\b/i;
const OTE = /\bOTEs?\b|\bon[- ]target\b|\btarget earnings\b/i;
const TOTAL = /\bTTC\b|\bTC\b|\btotal (?:target |expected |annual |target annual )?(?:cash|compensation|earnings)\b/i;
// "$180,000 USD OTE 50/50": the label comes after the number.
const LABEL_AFTER = /^[\s;,(]{0,3}(?:(?:USD|CAD|EUR|GBP)[\s;,(]{0,3})*(?:annual )?(OTE\b|on[- ]target|TC\b|total (?:target )?(?:cash|compensation|earnings))/i;
const BASE = /\b(?:base|salary|hourly|wages?)\b/i;

function currencyOf(...marks: Array<string | undefined>) {
  const all = marks.filter(Boolean).join(" ").toUpperCase();
  if (/CA?D?\s?\$|CAD/.test(all.replace(/US\s?\$|USD/g, ""))) return "CAD";
  if (/€|EUR/.test(all)) return "EUR";
  if (/£|GBP/.test(all)) return "GBP";
  return "USD";
}

function periodFrom(value: string): PayPeriod | null {
  if (/(?:\/|\bper |\ban )\s?(?:hour|hr|h)\b|\bhourly\b/i.test(value)) return "hour";
  if (/(?:\/|\bper |\ba )\s?(?:month|mo)\b|\bmonthly\b/i.test(value)) return "month";
  if (/(?:\/|\bper |\ba )\s?(?:week|wk)\b|\bweekly\b/i.test(value)) return "week";
  if (/(?:\/|\bper |\ba )\s?day\b|\bdaily rate\b/i.test(value)) return "day";
  if (/(?:\/|\bper |\ba )\s?(?:year|yr|annum)\b|\bannual/i.test(value)) return "year";
  return null;
}

const LIMITS: Record<PayPeriod, [number, number]> = {
  hour: [3, 750], day: [50, 6_000], week: [250, 25_000], month: [1_000, 80_000], year: [15_000, 2_000_000],
};

/** The stated period wins only when the size of the numbers agrees with it. */
function resolvePeriod(min: number, max: number, stated: Array<PayPeriod | null>): PayPeriod | null {
  const fits = (period: PayPeriod) => min >= LIMITS[period][0] && max <= LIMITS[period][1];
  for (const period of stated) if (period && fits(period)) return period;
  if (min >= 15_000 && fits("year")) return "year";
  // "Pay range: $31.50 - $38.50" names no period, but only an hourly rate is this small.
  if (max > min && min >= 12 && max < 80) return "hour";
  return null;
}

function amount(raw: string, thousands: boolean) {
  const value = Number(raw.replace(/,/g, ""));
  return thousands && value < 1_000 ? value * 1_000 : value;
}

function collect(text: string): PayRange[] {
  const hits: PayRange[] = [];
  let previous: { end: number; kind: PayKind } | null = null;
  const consider = (
    start: number, end: number, min: number, max: number, currency: string, strict: boolean
  ) => {
    // "(does not include bonus, equity and benefits)" is a side note, not a label.
    const before = text.slice(Math.max(0, start - 320), start)
      .replace(/\([^()]{0,200}\)/g, " ").slice(-200);
    const after = text.slice(end, end + 130);
    const near = before.slice(-70);
    if (NOT_PAY_AFTER.test(after)) return;
    const words = near.match(new RegExp(PAY_WORD.source, "gi"));
    const lastPay = words ? near.toLowerCase().lastIndexOf(words[words.length - 1].toLowerCase()) : -1;
    const barred = near.match(NOT_PAY_BEFORE);
    if (barred && (barred.index ?? 0) > lastPay) return;
    // A second range right after an accepted one ("NYC: $a-$b, SF: $c-$d").
    const follows = previous !== null && start - previous.end < 90;
    if (strict) {
      if (!/\b(?:salary|compensation|pay|pays|wage|OTE|base|rate)\b[^.$]{0,40}$/i.test(before) && !periodFrom(after.slice(0, 12))) return;
      if (/\b(?:up to|over|more than|plus|additional|averag\w+|approximately|max(?:imum)?)\W*$/i.test(before) || /^\+/.test(after)) return;
      if (!PAY_WORD.test(before.slice(-120))) return;
    } else if (!follows && !PAY_WORD.test(before) && !PAY_AFTER.test(after)) return;
    if (!(min > 0) || max < min || max / min > 6) return;
    const period = resolvePeriod(min, max, [
      periodFrom(text.slice(start, end)), periodFrom(after.slice(0, 22)), periodFrom(near), periodFrom(before),
    ]);
    if (!period) return;
    const sentence = before.slice(Math.max(before.lastIndexOf(". "), before.lastIndexOf("; "), before.length - 110) + 1);
    const nearOwn: string = follows && previous ? text.slice(previous.end, start) : sentence;
    const trailing = after.match(LABEL_AFTER);
    // "$185K — $231K USD OTE $370K — $462K": that OTE belongs to the next number.
    const trails = trailing && !/^[^$€£]{0,60}[$€£]/.test(after.slice(trailing[0].length)) ? trailing[1] : "";
    const label = trails || nearOwn;
    const kind: PayKind = OTE.test(label) && !/\bbase\b[^$]{0,30}$/i.test(label) ? "ote"
      : TOTAL.test(label) && !/\bbase\b[^$]{0,30}$/i.test(label) ? "total"
      : BASE.test(label) || /^\W{0,4}(?:USD\W{0,3})?(?:annual )?(?:base|salary)/i.test(after) ? "base"
      : follows && previous ? previous.kind : "stated";
    hits.push({ min, max, currency, period, kind });
    previous = { end, kind };
  };
  const used: Array<[number, number]> = [];
  for (const match of text.matchAll(RANGE)) {
    const [whole, sym1, n1, k1, code1, sym2, n2, k2, code2] = match;
    if (!sym1 && !sym2 && !code1 && !code2) continue;
    const start = match.index;
    const end = start + whole.length;
    used.push([start, end]);
    if (/[mb]/i.test(k2 || "")) continue;
    // "$170-210K" states thousands once for both ends.
    const min = amount(n1, Boolean(k1) || (Boolean(k2) && Number(n1.replace(/,/g, "")) < 1_000));
    const max = amount(n2, Boolean(k2) || (Boolean(k1) && Number(n2.replace(/,/g, "")) < 1_000));
    consider(start, end, min, max, currencyOf(sym1, code1, sym2, code2, text.slice(end, end + 5)), false);
  }
  if (!hits.length) {
    for (const match of text.matchAll(SINGLE)) {
      const [whole, sym, n, unit, code] = match;
      const start = match.index;
      if (/[mb]/i.test(unit || "") || used.some(([a, b]) => start >= a && start < b)) continue;
      const value = amount(n, Boolean(unit));
      consider(start, start + whole.length, value, value, currencyOf(sym, code), true);
    }
  }
  return hits;
}

/**
 * The pay a posting states. Base pay beats on-target pay. When a posting lists
 * several base ranges (by city or level) the result spans all of them.
 */
export function parsePayRange(description: string): PayRange | null {
  if (!description || !/[$€£]|&#|USD|CAD|EUR|GBP|&(?:pound|euro|dollar)/i.test(description)) return null;
  const hits = collect(postingPlainText(description));
  if (!hits.length) return null;
  // Base pay first, then an unlabelled range, then OTE, then total compensation.
  const kind = (["base", "stated", "ote", "total"] as const)
    .find((wanted) => hits.some((hit) => hit.kind === wanted));
  const pool = hits.filter((hit) => hit.kind === kind);
  const lead = pool[0];
  const same = pool.filter((hit) => hit.currency === lead.currency && hit.period === lead.period);
  return {
    min: Math.min(...same.map((hit) => hit.min)),
    max: Math.max(...same.map((hit) => hit.max)),
    currency: lead.currency,
    period: lead.period,
    kind: lead.kind,
  };
}

const PREFIX: Record<string, string> = { USD: "$", CAD: "CA$", EUR: "€", GBP: "£", AUD: "A$" };
const SUFFIX: Record<PayPeriod, string> = { year: "", month: "/mo", week: "/wk", day: "/day", hour: "/hr" };

/** "$180K–$250K", "$38–$41/hr", "CA$120K–CA$150K", "$180K–$210K OTE". */
export function formatPayRange(pay: PayRange) {
  const prefix = PREFIX[pay.currency] || `${pay.currency} `;
  const one = (value: number) => pay.period === "hour" || value < 1_000
    ? `${prefix}${Number.isInteger(value) ? value : value.toFixed(2)}`
    : `${prefix}${pay.period === "year" ? Math.round(value / 1_000) : Math.round(value / 100) / 10}K`;
  const low = one(pay.min);
  const high = one(pay.max);
  return `${low === high ? low : `${low}–${high}`}${SUFFIX[pay.period]}${pay.kind === "ote" ? " OTE" : pay.kind === "total" ? " total" : ""}`;
}

/** Pay the job board returned as separate fields. Null when the numbers make no sense. */
export function payFromFields(input: {
  min?: unknown; max?: unknown; currency?: unknown; interval?: unknown;
}): string {
  const number = (value: unknown) => {
    const parsed = typeof value === "number" ? value
      : typeof value === "string" && value.trim() ? Number(value.replace(/,/g, "")) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  };
  const low = number(input.min) ?? number(input.max);
  const high = number(input.max) ?? low;
  if (low === null || high === null || high < low) return "";
  const interval = String(input.interval ?? "").toLowerCase();
  const stated: PayPeriod | null = /hour/.test(interval) ? "hour" : /month/.test(interval) ? "month"
    : /week/.test(interval) ? "week" : /day|dail/.test(interval) ? "day" : /year|annual/.test(interval) ? "year" : null;
  const period = resolvePeriod(low, high, [stated]);
  if (!period) return "";
  return formatPayRange({
    min: low, max: high, period, kind: "stated",
    currency: String(input.currency || "USD").trim().toUpperCase(),
  });
}

/** Pay for display: what the board states as a field, else what the text states. */
export function resolveCompensation(structured: string, description: string) {
  if (structured && structured !== PAY_UNKNOWN) {
    // Feeds that give a code and raw numbers ("USD 160000–200000 per year").
    const fields = /^[A-Z]{3}\s?\d/.test(structured) ? parsePayRange(`Pay: ${structured}`) : null;
    const label = fields ? formatPayRange(fields) : structured;
    // Pay fields never say "on-target earnings"; the text does. Keep its label
    // when both give the same numbers, so commission is not shown as salary.
    const stated = parsePayRange(description);
    const text = stated && stated.kind !== "base" ? formatPayRange(stated) : "";
    return text.replace(/ (?:OTE|total)$/, "") === label ? text : label;
  }
  const parsed = parsePayRange(description);
  return parsed ? formatPayRange(parsed) : PAY_UNKNOWN;
}

const PER_YEAR: Record<string, number> = { "/hr": 2_080, "/day": 260, "/wk": 52, "/mo": 12 };

/** The top of a pay label as one year of full-time work, in the currency of the label; null when it states no number. */
export function yearlyTop(label: string): number | null {
  const amounts = [...label.matchAll(/([\d,]+(?:\.\d+)?)(K?)/g)].map(([, value, k]) => Number(value.replace(/,/g, "")) * (k ? 1_000 : 1)).filter((value) => value > 0);
  if (!amounts.length) return null;
  const unit = label.match(/\/(?:hr|day|wk|mo)/)?.[0];
  return Math.round(Math.max(...amounts) * (unit ? PER_YEAR[unit] : 1));
}
