/**
 * Open roles written straight on a company's own careers page, with no job
 * system behind it and no JobPosting data. Many Seed companies list two or
 * three roles this way.
 *
 * A role counts only when its title is tied to a way to apply (its own page,
 * a form, or an email address). A title alone is not a job: team pages are
 * full of them ("Head of Engineering").
 */
import { registrableDomain } from "./domain-registry";
import { locationCountries } from "./job-normalization";
import { decodeEntities, htmlToText } from "./radar/free-check/text";

export const CAREERS_PAGE_ROLES_VERSION = "1.0";

export type PageRole = { title: string; applyUrl: string; context: string };

const ROLE_WORD = /\b(?:engineers?|developers?|scientists?|researchers?|designers?|managers?|directors?|head of|vp|vice president|lead|analysts?|architects?|recruiters?|associates?|specialists?|representatives?|account executives?|sdr|bdr|coordinators?|technicians?|counsel|accountants?|controllers?|administrators?|assistants?|interns?|internship|fellows?|chief of staff|operations|marketers?|writers?|nurses?|physicians?|therapists?|machinists?|operators?|mechanics?|consultants?|strategists?|generalists?|growth|gtm|devops|sre|founding [a-z]+)\b/i;
const NOT_ROLE = /\b(?:open (?:roles|positions)|we(?:'|’)?re hiring|our team|meet the|privacy|cookie|learn more|read more|view all|see all|sign up|log ?in|book a|request a|contact|blog|case stud|webinar|podcast|terms|lead with|how (?:to|we)|why |what |for (?:engineers|developers|managers|teams))\b/i;
/** "Customer Success Manager" and "Solutions Architect" are roles; "Operations Platform" is a product. */
const PRODUCT_WORD_LAST = /\b(?:solutions?|platform|customers?|resources)$/i;
const CAREER_PAGE = /(?:^|\/)(?:careers?|jobs?|join(?:-us|-our-team)?|work-with-us|hiring|(?:job-|current-)?openings?|open-(?:roles|positions|jobs)|positions?|vacanc(?:y|ies))(?:\/|$)/i;
const CAREER_HOST = /^(?:careers?|jobs|join|hiring)\./i;
/** Services that hold the job pages of many companies. */
export const FORM_HOST = /(?:^|\.)(?:forms\.gle|docs\.google\.com|typeform\.com|tally\.so|airtable\.com|notion\.site|notion\.so|wellfound\.com|linkedin\.com|dover\.com|polymer\.co|teamtailor\.com|pinpointhq\.com|applytojob\.com|jazz\.co|kula\.ai|comeet\.com|paylocity\.com|trinethire\.com|zohorecruit\.com|freshteam\.com|homerun\.co|join\.com|careerpuck\.com|welcometothejungle\.com|hibob\.com|jobvite\.com|icims\.com|myworkdayjobs\.com|adp\.com|gusto\.com|indeed\.com)$/i;

export function isCareersPage(pageUrl: string) {
  const url = new URL(pageUrl);
  return CAREER_PAGE.test(url.pathname) || /^#(?:[a-z]+-)?(?:careers?|jobs?|roles|open-(?:roles|positions)|openings?|join-us|hiring)$/i.test(url.hash) || CAREER_HOST.test(url.hostname);
}

export function looksLikeRoleTitle(value: string) {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length < 4 || text.length > 90 || text.split(" ").length > 11) return false;
  if (/[.!?]$/.test(text) || /^(?:we|you|our|your|as|the|this|if|and|i)\b/i.test(text)) return false;
  return ROLE_WORD.test(text) && !NOT_ROLE.test(text) && !PRODUCT_WORD_LAST.test(text);
}

/** The short line that states a place in the US or Canada ("San Francisco, CA", "Remote (US)"), or "". */
export function statedPlace(lines: string[], title = "") {
  let inTitle = "";
  for (const raw of lines) {
    const line = raw.replace(/\bSF\b/g, "San Francisco");
    const labelled = line.match(/\blocation\s*:\s*([^|·•]{2,80})/i)?.[1]?.trim();
    for (const part of [labelled || "", ...line.split(/\s*[|·•]\s*/)]) {
      if (part && part.length <= 60 && part.split(" ").length <= 9 && !/[.!?]$|[$€£≈]/.test(part) && locationCountries(part).size) {
        // "Account Executive - Seattle" holds a place, but the page's own location line is better.
        if (title && part.trim().toLowerCase() === title.trim().toLowerCase()) { inTitle ||= part; continue; }
        return part.replace(/^location\s+(?=[A-Z])/i, "");
      }
    }
  }
  return inTitle;
}

/** "Founding Engineer San Francisco · Full-time Apply" -> "Founding Engineer": the first block of a role card. */
export const blocks = (html: string) => decodeEntities(html
  .replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/gi, " ")
  .replace(/<\/?(?:h[1-6]|p|div|li|ul|section|article|br|tr|td|button)\b[^>]*>/gi, "\n")
  .replace(/<\/span>\s*<span\b[^>]*>/gi, "\n")
  .replace(/<[^<>]+>/g, " "))
  .split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);

function applyTarget(href: string, pageUrl: string): string | null {
  if (/^mailto:/i.test(href)) return href.length > 12 ? href : null;
  let url: URL;
  try { url = new URL(decodeEntities(href), pageUrl); } catch { return null; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const page = new URL(pageUrl);
  if (FORM_HOST.test(url.hostname)) return url.href;
  if (registrableDomain(url.hostname) !== registrableDomain(page.hostname)) return null;
  const samePage = url.pathname.replace(/\/$/, "") === page.pathname.replace(/\/$/, "") && url.hostname === page.hostname;
  // "#role-3" and "?job=3" on the careers page itself are role links; the bare page is not.
  if (samePage) return url.hash.length > 1 || url.search.length > 1 ? url.href : null;
  return CAREER_PAGE.test(url.pathname) || /apply|role/i.test(url.pathname) || CAREER_HOST.test(url.hostname) ? url.href : null;
}

/**
 * "APPLY: Field Engineer", or an email with the subject "Application to Field
 * Engineer". The page itself says that this is a role, so the title needs no
 * known role word ("Member of the Technical Staff", "Founder's Office").
 */
function statedRole(href: string, text: string) {
  const plainText = text.replace(/\s+/g, " ").trim();
  // WordPress writes "Learn more : Implementation Engineer" under each role. The title must look like a role there.
  const learnMore = plainText.match(/^(?:learn|read|find out) more\s*[:–—-]\s*(.{3,80})$/i)?.[1];
  const fromText = plainText.match(/^apply(?: now)?(?: for)?\s*[:–—-]\s*(.{3,80})$/i)?.[1] || (learnMore && looksLikeRoleTitle(learnMore) ? learnMore : undefined);
  const subject = /^mailto:/i.test(href) ? decodeEntities(href).match(/[?&]subject=([^&]*)/i)?.[1] : undefined;
  let fromSubject: string | undefined;
  try { fromSubject = subject && decodeURIComponent(subject.replace(/\+/g, " ")).trim().match(/^(?:[\w.&' -]{2,40} )?application(?:\s*:|\s+(?:to|for)(?: the)?\s*:?)\s*(.{3,80})$/i)?.[1]; } catch { /* not readable */ }
  const title = (fromText || fromSubject || "").trim();
  return title && !/\b(?:general|open|spontaneous) application\b|^(?:acme|your|role|position|job)\b/i.test(title) ? title : null;
}

/** Cloudflare hides email addresses from plain readers: the first byte is the key of the others. */
export function showHiddenEmails(html: string) {
  return html.replace(/(?:https?:\/\/[^"'\s/]+)?\/cdn-cgi\/l\/email-protection#((?:[0-9a-f]{2}){6,})/gi, (whole, hex: string) => {
    const bytes = hex.match(/../g)!.map((pair) => parseInt(pair, 16));
    const address = String.fromCharCode(...bytes.slice(1).map((byte) => byte ^ bytes[0]));
    return /^[^\s"'<>]+@[^\s"'<>]+$/.test(address) ? `mailto:${address}` : whole;
  });
}

/** "Account Executive Boston" with the title "Account Executive" also gives the line "Boston". */
const withoutTitle = (lines: string[], title: string) => lines.flatMap((line) => {
  const rest = line.toLowerCase().startsWith(`${title.toLowerCase()} `) ? line.slice(title.length).replace(/^[\s,|·•–—-]+/, "") : "";
  return rest ? [title, rest] : [line];
});

/** Pure: roles on one careers page. Empty when the page is not a careers page. */
export function rolesFromCareersPage(source: string, pageUrl: string): PageRole[] {
  if (!isCareersPage(pageUrl)) return [];
  const html = showHiddenEmails(source);
  const body = html.replace(/<(script|style|svg|noscript|nav|footer)\b[\s\S]*?<\/\1>/gi, " ");
  const roles = new Map<string, PageRole>();
  const add = (title: string, applyUrl: string, context: string) => {
    const clean = title.replace(/\s+/g, " ").replace(/\s*[-–|→>]+\s*$/, "").trim();
    const key = `${clean.toLowerCase()}`;
    const known = roles.get(key);
    // The same role can have two links ("#role" in a list, then its own section): keep the one that states a place.
    if (!known || !statedPlace(known.context.split(" · "), clean) && statedPlace(context.split(" · "), clean)) roles.set(key, { title: clean, applyUrl, context: context.slice(0, 6_000) });
  };
  const anchors = [...body.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  // 1. The link itself holds the title (a role card or a plain link).
  let after = 0;
  for (const anchor of anchors) {
    const target = applyTarget(anchor[1], pageUrl);
    if (!target) continue;
    const stated = statedRole(anchor[1], htmlToText(anchor[2]));
    if (stated) {
      // The row around the link holds the place: from the title down to this link.
      const row = blocks(body.slice(Math.max(after, anchor.index! - 6_000), anchor.index!));
      const at = row.findLastIndex((line) => line.toLowerCase().includes(stated.toLowerCase()));
      add(stated, target, withoutTitle([...(at >= 0 ? row.slice(at) : [stated]), ...blocks(anchor[2])], stated).join(" · "));
      after = anchor.index! + anchor[0].length;
      continue;
    }
    const lines = blocks(anchor[2]);
    const title = lines.slice(0, 3).find(looksLikeRoleTitle);
    if (title) add(title, target, lines.join(" · "));
  }
  // 2. A heading with the title, and an "Apply" link before the next heading.
  const headings = [...body.matchAll(/<(h[1-6]|summary|button)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  headings.forEach((heading, index) => {
    const title = htmlToText(heading[2]);
    if (!looksLikeRoleTitle(title)) return;
    const start = heading.index! + heading[0].length;
    const nextRole = headings.slice(index + 1).find((item) => looksLikeRoleTitle(htmlToText(item[2])));
    const section = body.slice(start, Math.min(nextRole?.index ?? body.length, start + 20_000));
    for (const link of section.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      if (!/\b(?:apply|email|send|submit|view|details|learn|join)\b|@/i.test(htmlToText(link[2]))) continue;
      const target = /^mailto:/i.test(link[1]) ? link[1] : applyTarget(link[1], pageUrl);
      if (target) { add(title, target, blocks(section).join(" · ")); return; }
    }
  });
  return [...roles.values()].slice(0, 100);
}

const OPEN_ROLES_LINK = /\b(?:(?:see|view|explore|check|browse|find|search|our|all|current|available|open)\b.{0,25}\b(?:roles|positions|openings|jobs|opportunities)|we(?:'|\u2019)re hiring)\b/i;

/** "See open positions" on a careers page that lists no role itself: where the list really is. */
export function openRolesLinks(html: string, pageUrl: string) {
  const page = new URL(pageUrl);
  const out = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = htmlToText(match[2]);
    if (text.length > 60 || !OPEN_ROLES_LINK.test(text)) continue;
    try {
      const url = new URL(decodeEntities(match[1]), pageUrl);
      if (url.protocol === "https:" && (url.hostname !== page.hostname || url.pathname.replace(/\/$/, "") !== page.pathname.replace(/\/$/, ""))) out.add(url.href);
    } catch { /* not a link */ }
  }
  return [...out].slice(0, 3);
}

/** Most of the page's words are also on the home page: the site answered an unknown address with its home page. */
export function samePageText(home: string, page: string) {
  const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) || []);
  const known = words(home);
  const own = [...words(page)];
  return own.length === 0 || own.filter((word) => !known.has(word)).length < Math.max(4, own.length * 0.05);
}

/** Job numbers in the links of a company that shows its job system inside its own design ("/careers?ashby_jid=..."). */
export function embeddedJobIds(roles: Array<{ applyUrl: string }>) {
  const ids = (name: string) => [...new Set(roles.map((role) => { try { return new URL(role.applyUrl).searchParams.get(name) || ""; } catch { return ""; } }).filter(Boolean))];
  return { ashby: ids("ashby_jid"), greenhouse: ids("gh_jid") };
}

/** "View open roles" on a page where we read none: the list is hidden from us, which is not the same as "no open jobs". */
export function saysItHires(text: string) {
  const plain = text.replace(/\s+/g, " ");
  if (/\b(?:no|not any|don(?:'|’)?t have(?: any)?) (?:current(?:ly)? |active |available |open )*(?:roles?|positions?|openings?|vacanc(?:y|ies)|jobs?)\b|\bnot (?:currently |actively )?hiring\b|\bcheck back\b/i.test(plain)) return false;
  return /\b(?:open|current|available) (?:roles|positions|openings|jobs)\b|\bwe(?:'|’)re hiring\b|\bjob openings\b/i.test(plain);
}
