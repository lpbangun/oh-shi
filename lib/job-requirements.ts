import { postingPlainText } from "./pay-range";

/**
 * Visa, citizenship and experience rules that a posting states in its text.
 * Plain rules, no model. `null` always means "not stated", never "no".
 */
export type VisaSponsorship =
  | "offered"
  | "not_offered"
  /** The text says yes and no: some visas only, or transfers only. */
  | "limited";
export type WorkEligibility =
  /** US citizens, or a US security clearance, which needs citizenship. */
  | "us_citizens_only"
  /** Citizens, green card holders, refugees and asylees (the ITAR meaning). */
  | "us_persons_only"
  /** US persons, or others if the employer can get an export licence. */
  | "us_persons_or_licence";

export type JobRequirements = {
  visaSponsorship: VisaSponsorship | null;
  workEligibility: WorkEligibility | null;
  /** Lowest number of years that satisfies the posting. */
  minYears: number | null;
};

/** Raise this when a rule changes, so that the backfill reads old jobs again. */
export const REQUIREMENTS_VERSION = 2;

const BREAKS = /<\/?(?:p|li|br|div|h\d|ul|ol|tr|section)\b[^<>]{0,2000}>|&lt;\/?(?:p|li|br|div|h\d|ul|ol|tr|section)\b(?:(?!&lt;).){0,2000}?&gt;/gi;

/** Many boards send flat text, so a heading runs into the line before it. */
const FLAT_HEADING = /\s+(?=(?:(?:Preferred|Minimum|Basic|Required|Additional|Desired|Optional|Bonus|Key|PREFERRED|MINIMUM|BASIC|REQUIRED|ADDITIONAL|DESIRED|OPTIONAL|BONUS) (?:Qualifications?|Requirements?|Skills|Experience|Points|QUALIFICATIONS?|REQUIREMENTS?|SKILLS|EXPERIENCE|POINTS)|Nice[- ][Tt]o[- ][Hh]aves?|NICE[- ]TO[- ]HAVES?|ITAR R|What (?:We|You|Makes|we|you)|WHAT (?:WE|YOU)|About (?:the|The|You|you|Us)|Compensation (?:and|&)|Benefits)\b)/;

function sentences(description: string) {
  return postingPlainText(description.replace(BREAKS, " ¶ ").replace(/\n+/g, " ¶ "))
    .replace(/[’‘]/g, "'").replace(/[‐‑‒–—−]/g, "-")
    // "U.S. citizen" must not end a sentence.
    .replace(/\bU\.\s?S\.(?:\s?A\.)?/g, "US")
    .replace(/\b(H)-?1-?B\b/gi, "H-1B")
    .split(/\s*¶\s*|(?<=[.!?;])\s+(?=[A-Z"•*-])|\s+[•●]\s+|\s-\s(?=[A-Z])/)
    .flatMap((part) => part.split(FLAT_HEADING))
    .map((part) => part.trim()).filter(Boolean);
}

const SOFT_HEADING = /^(?:nice[- ]to[- ]haves?|bonus(?: points)?|preferred(?: \w+)?|optional(?: \w+)?|bonus \w+|what makes you stand out|pluses|extra credit|even better|good to have|desired(?: \w+)?)\b.{0,25}$/i;
const HEADING = /^(?:[A-Z][^a-z]{5,60}|.{4,45}:|(?:about|benefits|compensation|culture|requirements|required|minimum|basic|must|qualifications|responsibilities|what|who|why|how|our|perks|salary|location|additional|important|us|itar|export|security)\b[^.,]{0,45})$/i;
const CAPITALS = /^[A-Z][^a-z]{5,60}$/;

/** Marks the lines under "Nice to have": they are wishes, not rules. */
function softLines(parts: string[]) {
  let soft = false;
  return parts.map((part) => {
    if (SOFT_HEADING.test(part)) soft = true;
    else if (CAPITALS.test(part) || (/^[A-Z]/.test(part) && HEADING.test(part))) soft = false;
    return soft;
  });
}

const EQUAL_OPPORTUNITY = /national origin|regardless of|without regard|discriminat|protected (?:class|status|veteran|characteristic)|equal opportunity|marital|pregnan/i;

const VISA = String.raw`(?:visas?\b|H-1B|O-1\w?\b|\bTN\b|E-3\b|immigration|work (?:permit|authori[sz]ation)|employment authori[sz]ation|green card)`;
const VISA_TOPIC = new RegExp(String.raw`${VISA}|sponsorship\b.{0,40}\b(?:candidates?|applicants?|role|position|employment|work)\b|\b(?:candidates?|applicants?|role|position|employment|work)\b.{0,80}\bsponsorship\b`, "i");
const NOT_VISA_SPONSOR = /\b(?:company|employer|executive|customer|event|conference|clinical|fully|brand|media)[- ]sponsor|sponsor(?:ed)? (?:events?|health|medical|insurance|401)/i;
const NO_SPONSOR: RegExp[] = [
  /\b(?:not|unable|cannot|can't|don't|won't|doesn't|isn't|aren't|never|no longer)\b(?! only)[^.;]{0,70}\bsponsor/i,
  /\bno (?:visa |H-1B |immigration |employment |work )*sponsorship/i,
  /\bwithout\b[^.;]{0,60}\bsponsor/i,
  /\bsponsorship\b[^.;]{0,50}\b(?:not|unavailable|isn't|cannot|can't)\b/i,
  /\bsponsorship(?: available)?\s*[:?-]\s*(?:no\b|not\b|none|n\/a|unavailable)/i,
  /\b(?:not|unable)\b[^.;]{0,50}\b(?:provide|offer|support|supporting|providing|offering)\b[^.;]{0,30}\bvisas?\b/i,
];
const YES_SPONSOR: RegExp[] = [
  /\b(?:we|we'll|we're|will|can|do|does|able to|happy to|willing to|open to|also)\s+(?:\w+\s+){0,3}?(?:sponsor(?:ing)?|support(?:ing)?|provide|offer|cover)\b[^.;]{0,45}(?:VISA)/i,
  /\b(?:will|can|do|able to|happy to|willing to) sponsor\b/i,
  /(?:VISA)[^.;:]{0,20}\bsponsorship\b[^.;]{0,40}\b(?:available|offered|provided|supported|possible|considered|yes)\b/i,
  /\bsponsorships?(?: is| are)?(?: available)?\s*[:?-]?\s*(?:yes\b|available|provided|offered|for (?:exceptional|strong|qualified|the right|eligible|international))/i,
  /\bvisa sponsorship\s*[:-]\s*(?:we\b|supported|supports?\b|H-1B|O-1|TN\b)/i,
  /\b(?:offer|provide|offering|providing|includes?|including|support)\b[^.;]{0,30}\b(?:visa|H-1B|immigration)(?: and \w+)? (?:sponsorship|support|assistance)\b/i,
  /\bopen to\b[^.;]{0,40}\b(?:visas?|sponsorship)\b/i,
  /\bsponsorship available\b/i,
].map((rule) => new RegExp(rule.source.replaceAll("(?:VISA)", VISA), "i"));

/** A benefits line such as "Relocation and visa sponsorship support" has no verb. */
const BENEFIT_LINE = /\bvisa (?:sponsorship|support|assistance)\b/i;
const TRANSFER = /\bH-1B (?:visa )?transfers?\b/i;

function readVisa(parts: string[]): VisaSponsorship | null {
  let yes = false;
  let no = false;
  let transfersOnly = false;
  for (const part of parts) {
    if ((!/sponsor|visa/i.test(part) || !(VISA_TOPIC.test(part) || /\bsponsorship (?:not |un)?available\b/i.test(part))) && !TRANSFER.test(part)) continue;
    // A question on the application form is not the employer's answer.
    if (/\b(?:will|do|would) you\b[^.]{0,80}\b(?:require|need)\b/i.test(part)) continue;
    if (NOT_VISA_SPONSOR.test(part) && !/visa sponsor|sponsor[^.]{0,20}visa|H-1B|sponsorship (?:not )?available/i.test(part)) continue;
    let rest = part;
    for (const rule of NO_SPONSOR) {
      const hit = rule.exec(rest);
      if (!hit) continue;
      no = true;
      rest = rest.replace(hit[0], " ");
    }
    if (TRANSFER.test(rest) && !/\bnew\b|O-1|\bTN\b|E-3|\bvisas\b/i.test(rest)) transfersOnly = true;
    else if (YES_SPONSOR.some((rule) => rule.test(rest)) || (BENEFIT_LINE.test(rest) && rest.length < 120) || /\(visa sponsorship\)/i.test(rest)) yes = true;
  }
  return (yes && no) || (transfersOnly && !yes) ? "limited" : yes ? "offered" : no ? "not_offered" : null;
}

const SOFT = /\b(?:prefer(?:red|ence|ably)?|(?:a|big|strong|huge) plus|is a plus|bonus|nice[- ]to[- ]have|ideal(?:ly)?|desir(?:ed|able)|may|might|could|some (?:positions|roles)|any active|helpful|advantage\w*)\b/i;
const MUST = /\b(?:must|require[ds]?|requirements?|requires|requiring|only|limited to|restrict(?:s|ed)|need(?:s|ed)? to|have to|mandatory|necessary|eligible|ability to obtain|able to obtain|hold)\b|^US persons?\b/i;

const RANK: Record<WorkEligibility, number> = { us_citizens_only: 3, us_persons_only: 2, us_persons_or_licence: 1 };
/** The words around a match, so that a "may" elsewhere in the sentence does not count. */
function isSoft(part: string, at: RegExp) {
  const hit = at.exec(part);
  return hit ? SOFT.test(part.slice(Math.max(0, hit.index - 60), hit.index + hit[0].length + 30)) : false;
}

const CLEARANCE = /\b(?:security clearance|(?:top[- ])?secret clearance|TS\/SCI|active clearance)\b/i;

function readEligibility(parts: string[]): WorkEligibility | null {
  let found: WorkEligibility | null = null;
  const soft = softLines(parts);
  parts.forEach((part, index) => {
    if (EQUAL_OPPORTUNITY.test(part)) return;
    // Legal text often follows the "nice to have" list with no heading of its own.
    if (soft[index] && !/\b(?:must|required to|restrict(?:s|ed)|only)\b/i.test(part)) return;
    // The list of who qualifies often runs into the next sentence.
    const near = `${part} ${parts[index + 1] || ""}`;
    const licence = /\b(?:eligible|able|ability) to (?:obtain|receive)\b[^.;]{0,60}\b(?:authori[sz]ations?|licen[cs]es?)\b/i.test(near);
    const list = /\b(?:US )?citizens?\b[^.]{0,200}\b(?:permanent resident|green card|protected individual|refugee|asylee|1324b)/i.test(near);
    const person = /\bUS persons?\b/i.test(part);
    let here: WorkEligibility | null = null;
    if ((list || person) && MUST.test(part) && !isSoft(part, /\bUS persons?\b|\bcitizens?\b/i)) {
      here = licence ? "us_persons_or_licence" : "us_persons_only";
    } else if (!list && !person && (
      (/\bUS citizen(?:s|ship)?\b(?! or (?:otherwise )?(?:legally )?authori)/i.test(part) && MUST.test(part) && !isSoft(part, /\bUS citizen(?:s|ship)?\b/i)) ||
      (CLEARANCE.test(part) && !isSoft(part, CLEARANCE) && !/\bcanad/i.test(part) &&
        /\b(?:must|required?|requires|ability to obtain|able to obtain|eligib\w+ (?:to obtain|for)|active|current|hold)\b|^(?:(?:top[- ])?secret|TS\/SCI|US security clearance|security clearance)\b/i.test(part))
      || /^\W*(?:active |current )?US citizenship\W*$/i.test(part)
    )) {
      here = "us_citizens_only";
    }
    if (here && (!found || RANK[here] > RANK[found])) found = here;
  });
  return found;
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
const NUMBER = String.raw`\d{1,2}(?:\.5)?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen`;
const YEARS = new RegExp(
  String.raw`(?<![\d.,$/-])\b(${NUMBER})(?: ?\(\d{1,2}\))?\s*(?:\+|plus)?\s*(?:(?:-|to|or)\s*(${NUMBER})\s*(?:\+|plus)?)?\s*\+?\s*(?:years?|yrs?|YOE)\b(?:'|s')?`,
  "gi"
);
const EXPERIENCE = /experience|\bexp\b|YOE|background|track record|working (?:in|as|on|with)|\bworked\b|professional|building|leading|managing|selling|in (?:a|an) [\w -]{0,40}(?:role|position|environment)|career|proven|hands-on|\bin (?:sales|marketing|recruiting|engineering|software|product|finance|design|operations|consulting|customer)/i;
const NOT_EXPERIENCE = /\b(?:vest(?:ing|s)?|cliff|founded|for over|over the (?:last|past|next)|in the (?:last|past|next|first)|(?:last|past|next|first|every|each|within|after|per)\s*$|years? old|years? ago|anniversar|tenure|employment\)|sabbatical|of age|warranty|lease|contract length|combined|collective(?:ly)?|our (?:team|founders?))\b/i;

const NONE_NEEDED = /\bexperience\s+(?:is\s+)?(not\s+)?(?:required|needed|necessary)\b/gi;
/** "sales experience" is general here, "crypto experience" is about one subject. */
const GENERAL_WORDS = /^(?:(?:prior|previous)\s+)?(?:(?:work|professional|sales|relevant|formal|direct)\s+)?$/i;
/** "required to use our product", "needed with Kubernetes": not about the whole job. */
const NARROWED = /^\s+(?:(?:with|in|using|on)\b|to\s+(?:use|operate|run|set\s+up|install|access|attend|participate|get\s+started|buy|purchase|play|watch|read|understand)\b)/i;
const SOFT_BEFORE = /\b(?:preferred|bonus|nice[- ]to[- ]have|a plus|desired|optional)\b/i;

/** "no experience required", "prior experience is not required": about the job as a whole. */
function saysNoExperience(part: string) {
  return [...part.matchAll(NONE_NEEDED)].some((match) => {
    const before = part.slice(Math.max(0, match.index - 60), match.index);
    // The words of the same clause. "a role where experience is not required": those before "where" say nothing about it.
    const clause = before.replace(/^[^]*[^\w\s-]/, "").trimStart();
    const words = match[1] ? clause.replace(/^[^]*\b(?:and|or|but|that|where|when|as|role|position|job)\s+/i, "")
      : /(?:^|\s)no\s+((?:[\w-]+\s+){0,2})$/i.exec(clause)?.[1];
    const after = part.slice(match.index + match[0].length, match.index + match[0].length + 40);
    return words !== undefined && GENERAL_WORDS.test(words) && !NARROWED.test(after) && !SOFT_BEFORE.test(before.slice(-35));
  });
}

function readYears(parts: string[]): number | null {
  let required: number | null = null;
  const soft = softLines(parts);
  for (const [index, part] of parts.entries()) {
    if (soft[index] || !/years?|yrs?|YOE/i.test(part)) continue;
    for (const match of part.matchAll(YEARS)) {
      const before = part.slice(Math.max(0, match.index - 60), match.index);
      const after = part.slice(match.index + match[0].length, match.index + match[0].length + 90);
      const direct = /^\s*(?:'?\s*worth )?(?:of|in|as|on|with|\w+ing|(?:\w+[\s/-]){0,4}experience)\b/i.test(after);
      if (!direct && !EXPERIENCE.test(before.slice(-45) + after)) continue;
      if (/\b(?:in|under|just|for|than|about|only|founded|started|every)\s*$/i.test(before) && !/\b(?:more than|experience for)\s*$/i.test(before)) continue;
      if (NOT_EXPERIENCE.test(before.slice(-30)) || NOT_EXPERIENCE.test(after.slice(0, 25))) continue;
      if (/\b(?:we|our|team|founders?|company|has|with over)\b[^,;]{0,25}$/i.test(before) && !/\byou/i.test(before) && /^\s*(?:of )?(?:combined|collective|building|in business)/i.test(after)) continue;
      if (/\b(?:preferred|bonus|nice[- ]to[- ]have|is a plus|a plus|desired)\b/i.test(before.slice(-30) + after.replace(/\([^)]*\)/g, " "))) continue;
      // "no more than 3 years", "up to 2 years": a ceiling, not a floor.
      if (/\b(?:up to|less than|under|fewer than|no more than|maximum(?: of)?)\s*$/i.test(before)) { required ??= 0; continue; }
      const years = WORDS[match[1].toLowerCase()] ?? Number(match[1]);
      if (years > 20) continue;
      // "12+ years in design, or 8+ years with mission experience": the lower one is enough.
      if (required !== null && years < required && /\bor(?: at least)?\s*$/i.test(before)) required = years;
      else if (required === null || years > required) required = years;
    }
  }
  if (required !== null) return required;
  return parts.some((part, index) => !soft[index] && saysNoExperience(part)) ? 0 : null;
}

const VISA_LABELS: Record<string, string> = {
  offered: "offered",
  limited: "limited: some visas or transfers only, read the posting",
  not_offered: "not offered",
  not_checked: "not checked yet",
};
const ELIGIBILITY_LABELS: Record<string, string> = {
  us_citizens_only: "US citizens only (or a US security clearance)",
  us_persons_only: "US persons only: citizens, green card holders, refugees, asylees",
  us_persons_or_licence: "US persons, or others if the employer gets an export licence",
  not_checked: "not checked yet",
};

/** The three rules in words. A missing rule is always "not stated". */
export function describeRequirements(job: {
  visaSponsorship?: string | null; workEligibility?: string | null; minYearsExperience?: number | null;
}) {
  const unread = job.visaSponsorship === "not_checked" ? "not checked yet" : "not stated";
  return {
    visa_sponsorship: VISA_LABELS[job.visaSponsorship || ""] || "not stated",
    citizenship_rule: ELIGIBILITY_LABELS[job.workEligibility || ""] || "not stated",
    min_years_experience: job.minYearsExperience ?? unread,
  };
}

/** The stored columns, in the order the write statements bind them. */
export function requirementBindings(description: string | null | undefined) {
  const read = readJobRequirements(description);
  return [read.visaSponsorship, read.workEligibility, read.minYears, REQUIREMENTS_VERSION] as const;
}

export function readJobRequirements(description: string | null | undefined): JobRequirements {
  if (!description?.trim()) return { visaSponsorship: null, workEligibility: null, minYears: null };
  const parts = sentences(description);
  return { visaSponsorship: readVisa(parts), workEligibility: readEligibility(parts), minYears: readYears(parts) };
}
