/**
 * Free headcount from a public LinkedIn company page. Exact only when the page
 * shows one ("View all 1,234 employees", JSON-LD numberOfEmployees). A size
 * bucket ("51-200 employees") is a range and is never stored as a count.
 */
import { textNamesCompany } from "./match";
import { pageTitle } from "./text";
import type { PageResult } from "./driver";

export type LinkedInReading =
  | { kind: "exact"; count: number; evidence: string }
  | { kind: "range"; low: number; high: number | null; evidence: string }
  | { kind: "blocked"; reason: string }
  | { kind: "mismatch"; reason: string }
  | { kind: "none" };

const num = (value: string) => Number(value.replace(/[,.\s]/g, ""));
const sane = (value: number) => Number.isInteger(value) && value >= 1 && value <= 2_000_000;

/** Authwall, login redirect, rate limit or bot challenge instead of the company page. */
export function linkedInBlock(page: Pick<PageResult, "status" | "finalUrl" | "html" | "text">) {
  if (page.status === 999 || page.status === 429 || page.status === 403) return `HTTP ${page.status}`;
  if (page.status >= 500) return `HTTP ${page.status}`;
  if (/linkedin\.com\/(authwall|login|uas\/login|checkpoint|signup)/i.test(page.finalUrl)) return "authwall redirect";
  const head = `${pageTitle(page.html)} ${page.text.slice(0, 600)}`;
  if (/\b(authwall|captcha)\b|security verification|let'?s do a quick security check|are you a robot|unusual activity/i.test(`${head} ${page.html.slice(0, 4000)}`)) return "challenge page";
  if (/^\s*(sign (in|up)|log ?in|linkedin login|join linkedin)\b/i.test(pageTitle(page.html)) && !/employees/i.test(page.text)) return "login page";
  if (/join linkedin to see|sign in to (see|view)|join now to see/i.test(page.text.slice(0, 1500)) && !/employees/i.test(page.text)) return "login wall";
  return null;
}

function jsonLdEmployees(html: string): number | null {
  for (const block of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (node: unknown): number | null => {
        if (Array.isArray(node)) { for (const item of node) { const found = walk(item); if (found !== null) return found; } return null; }
        if (!node || typeof node !== "object") return null;
        const record = node as Record<string, unknown>;
        const employees = record.numberOfEmployees;
        if (employees !== undefined) {
          const value = typeof employees === "object" && employees ? (employees as Record<string, unknown>).value ?? (employees as Record<string, unknown>).maxValue : employees;
          if (typeof value === "number" && sane(value)) return value;
          if (typeof value === "string" && /^[\d,]+$/.test(value) && sane(num(value))) return num(value);
        }
        for (const child of Object.values(record)) { const found = walk(child); if (found !== null) return found; }
        return null;
      };
      const found = walk(JSON.parse(block[1]));
      if (found !== null) return found;
    } catch { /* malformed JSON-LD: ignore */ }
  }
  return null;
}

/** Does the page belong to this company? Title must name it, or the URL slug must match the name/domain. */
export function linkedInPageIsCompany(page: Pick<PageResult, "html" | "finalUrl" | "text">, company: { name: string; domain: string }) {
  const title = pageTitle(page.html) || page.text.slice(0, 200);
  if (textNamesCompany(title.replace(/\|\s*LinkedIn.*$/i, ""), company.name)) return true;
  const slug = page.finalUrl.match(/linkedin\.com\/company\/([^/?#]+)/i)?.[1]?.toLowerCase().replace(/[^a-z0-9]/g, "") || "";
  const label = company.domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  return Boolean(slug) && (slug === label || slug === company.name.toLowerCase().replace(/[^a-z0-9]/g, ""));
}

export function readLinkedInCompany(page: PageResult, company: { name: string; domain: string }): LinkedInReading {
  const blocked = linkedInBlock(page);
  if (blocked) return { kind: "blocked", reason: blocked };
  if (!linkedInPageIsCompany(page, company)) return { kind: "mismatch", reason: `page title "${pageTitle(page.html).slice(0, 80)}" does not name ${company.name}` };
  const text = `${page.text} ${page.html.replace(/<[^<>]+>/g, " ")}`.replace(/\s+/g, " ");
  const viewAll = text.match(/View all ([\d,]+) employees/i);
  if (viewAll && sane(num(viewAll[1]))) return { kind: "exact", count: num(viewAll[1]), evidence: viewAll[0] };
  const ld = jsonLdEmployees(page.html);
  if (ld !== null) return { kind: "exact", count: ld, evidence: `JSON-LD numberOfEmployees ${ld}` };
  const onLinkedIn = text.match(/(?<![\d,\-–+])([\d,]{1,9}) employees on LinkedIn/i);
  if (onLinkedIn && sane(num(onLinkedIn[1]))) return { kind: "exact", count: num(onLinkedIn[1]), evidence: onLinkedIn[0] };
  const range = text.match(/(?:company size\s*)?([\d,]+)\s*(?:[-–]\s*([\d,]+)|(\+))\s*employees/i);
  if (range && sane(num(range[1]))) return { kind: "range", low: num(range[1]), high: range[2] ? num(range[2]) : null, evidence: range[0].trim() };
  const bare = text.match(/(?<![\d,\-–+])([\d,]{1,9}) employees\b/i);
  if (bare && sane(num(bare[1]))) return { kind: "exact", count: num(bare[1]), evidence: bare[0] };
  return { kind: "none" };
}
