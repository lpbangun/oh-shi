/** The three most likely types of role beside a raise. It reuses the tested forecast; it is not a second model. */
import { dayMonth } from "./home/day-month";
import { formatAmount } from "./money";
import { afterRaise } from "./radar/after-raise";
import { nextRoleOf, type NextRolesForecast } from "./radar/next-roles";

export type LikelyRoles =
  | { kind: "forecast"; until: string; roles: Array<{ role: string; percent: string; listedNow: boolean }> }
  /** Not about this company: what others posted after such a round. So it never has a percentage. */
  | { kind: "common"; roundType: string; estimated: boolean; roles: string[] };

/** Fields of a software startup: the ones in SEC filings, and "Software". */
const TECH_FILING = /^(?:Other Technology|Software|Computers|Telecommunications|Business Services)$/;

/**
 * The common roles come from venture-backed startups, so they do not fit a school or a clinic. With open jobs, one of
 * the newest must be of a common type. Without open jobs, the field in the SEC filing must be technology.
 */
export function commonRolesFit(roles: string[], company: { industry: string | null; jobs: { newest: Array<{ title: string }> } }) {
  if (company.jobs.newest.length) return company.jobs.newest.some((job) => roles.includes(nextRoleOf(job.title) || ""));
  return !company.industry || TECH_FILING.test(company.industry);
}

/** Short forms of the type names that have "and" or a comma, so the sentence reads cleanly. */
const HIRE_WORD: Record<string, string> = {
  "People and recruiting": "recruiting",
  "Customer and solutions": "customer teams",
  "Finance and legal": "finance",
  "Product and design": "product",
  "Hardware and manufacturing": "hardware",
  "AI, research and data": "AI research",
};

/** Role names as they stand in the home sentence: lower case, with AI in capitals. */
export function hireWords(roles: string[]): string[] {
  return roles.map((role) => {
    const word = HIRE_WORD[role] ?? role.split(/\s+and\s+|,/i)[0].trim();
    return word.toLowerCase().replace(/\bai\b/g, "AI");
  });
}

export function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? "";
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export function roundPhrase(label: string, inferred: boolean): string {
  const noun = label.startsWith("Series") || label === "IPO" ? label : `${label} round`;
  const phrase = `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;
  return inferred ? `${phrase} (est.)` : phrase;
}

/** The same short date form the home block used before. */
export const raisedOn = (announcedOn: string) => dayMonth(announcedOn);

export type SentencePart = { text: string; dim?: boolean; name?: boolean };

export function sentenceParts(company: {
  name: string; amountUsd: number | null; roundLabel: string; roundInferred: boolean; announcedOn: string; roles: string[];
}): SentencePart[] {
  const words = hireWords(company.roles);
  const raised = company.amountUsd ? formatAmount(company.amountUsd) : "money";
  const lead = ` raised ${raised} in ${roundPhrase(company.roundLabel, company.roundInferred)} on ${raisedOn(company.announcedOn)}. It may hire across `;
  const parts: SentencePart[] = [{ text: company.name, name: true }, { text: lead, dim: true }];
  words.forEach((word, index) => {
    if (index > 0) parts.push(index === words.length - 1 ? { text: " and ", dim: true } : { text: ", " });
    parts.push({ text: word + (index === words.length - 1 ? "." : "") });
  });
  return parts;
}

/** Common short job titles that may stand alone before a separator ("SDR, Enterprise"). */
const SHORT_FORMS = new Set([
  "SDR", "BDR", "AE", "AM", "CSM", "PM", "EM", "CTO", "CEO", "CFO", "COO", "CMO", "CIO", "CISO",
  "VP", "SVP", "EVP", "GM", "HR", "IT", "PR", "QA", "UI", "UX", "RN", "NP", "PA", "EA", "GC",
  "ML", "AI", "SWE", "SRE",
]);

/** A short title for the "Open now" line: drop brackets and trailing parts, then cut at 32 characters. */
export function shortTitle(title: string): string {
  let text = String(title || "").replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, " ");
  // Nested brackets are rare; one more pass keeps them out.
  text = text.replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, " ").replace(/\s+/g, " ").trim();
  let removed = true;
  while (removed) {
    removed = false;
    const separators = /\s+(?:-|–|—|\|)\s+|,\s+/g;
    let match: RegExpExecArray | null;
    while ((match = separators.exec(text))) {
      const before = text.slice(0, match.index).trim();
      const words = before.split(/\s+/).filter(Boolean);
      if (words.length >= 2 || SHORT_FORMS.has(before.replace(/[^\w&]/g, "").toUpperCase())) {
        text = before.replace(/[\s,;:|–—-]+$/, "").trim();
        removed = true;
        break;
      }
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= 32) return text;
  let kept = "";
  for (const word of text.split(" ")) {
    const next = kept ? `${kept} ${word}` : word;
    if (next.length > 32) break;
    kept = next;
  }
  if (!kept) kept = text.slice(0, 32);
  return `${kept.replace(/[\s,;:|–—-]+$/, "").trim()}…`;
}

/** The real input of the first likely role, as a short phrase. Not written by a model. */
export function whyLine(forecast: NextRolesForecast | null): string | null {
  const item = forecast?.roles.find((role) => role.probability >= 0.075);
  const reason = item?.reason.trim();
  if (!item || !reason) return null;
  const role = hireWords([item.role])[0];
  const recent = reason.match(/^It posted (\d+) job titles? of this type in the last 90 days\./);
  if (recent) {
    const count = Number(recent[1]);
    return `${count} new ${role} ${count === 1 ? "job" : "jobs"} in the last 90 days`;
  }
  const older = reason.match(/^It has (\d+) older job titles? of this type open\./);
  if (older) {
    const count = Number(older[1]);
    return `${count} older ${role} ${count === 1 ? "job" : "jobs"} still open`;
  }
  if (/^It has no job of this type now\./.test(reason)) return `no ${role} job open now; startups often post this type`;
  return null;
}

export function likelyRoles(
  forecast: NextRolesForecast | null, raise: { roundType: string; roundInferred: boolean; announcedOn: string }, now: Date,
): LikelyRoles | null {
  if (forecast?.status === "forecast" && forecast.period && forecast.period.to >= now.toISOString().slice(0, 10)) {
    // Under about 10% a type is not "likely".
    const roles = forecast.roles.slice(0, 3).filter((item) => item.probability >= 0.075)
      .map((item) => ({ role: item.role, percent: item.percent, listedNow: item.listed_now }));
    return roles.length ? { kind: "forecast", until: forecast.period.to, roles } : null;
  }
  const common = afterRaise({ ...raise, roundInferred: false }, now);
  return common ? { kind: "common", roundType: raise.roundType, estimated: raise.roundInferred, roles: common.posted.slice(0, 3).map(([role]) => role) } : null;
}
