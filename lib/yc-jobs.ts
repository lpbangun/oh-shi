/**
 * Y Combinator "Work at a Startup" job pages.
 *
 * `https://www.ycombinator.com/companies/<slug>/jobs` is server-rendered
 * Rails + Inertia. The page carries an element with a `data-page` attribute
 * holding HTML-escaped JSON whose `props` include the company and its job
 * postings. The exact prop names are not stable public API, so this parser
 * locates the postings array by shape and tolerates missing fields. Fallbacks:
 * schema.org JobPosting JSON-LD, then anchors to `/companies/<slug>/jobs/<id>-...`.
 *
 * Completeness is deliberately strict: a page only counts as a complete
 * snapshot when it yields jobs, or when `data-page` clearly holds an empty
 * jobs array for this company. Anything else is incomplete so a parse miss can
 * never close previously observed jobs.
 */

export const YC_ADAPTER_VERSION = "1.0";
export const YC_ORIGIN = "https://www.ycombinator.com";
export const YC_USER_AGENT = "OH-SHI/1.0 yc-jobs-verifier (https://ohshi.work/about)";

/**
 * Off since the owner's decision of December 2026: the terms of Y Combinator do not allow this
 * reading. Each company's own board or careers page is the source. The parser stays for the case
 * that Y Combinator gives permission; only the tests turn it on.
 */
let pagesAreRead = false;
export const ycPagesAreRead = () => pagesAreRead;
export function readYcPagesInTests() { pagesAreRead = true; }

export type YcRawJob = {
  id: string;
  title: string;
  url: string;
  location: string;
  remote: boolean;
  employmentType: string;
  compensation: string;
  postedAt: string | null;
  description: string;
  department: string;
};

export type YcParseResult = {
  complete: boolean;
  /** Why the page is not a trustworthy snapshot (null when complete). */
  reason: string | null;
  source: "data-page" | "json-ld" | "anchors" | "none";
  jobs: YcRawJob[];
};

type JsonRecord = Record<string, unknown>;
const isObject = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) =>
  typeof value === "string" ? value.trim()
    : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const plain = (value: unknown) => text(value)
  .replace(/<[^<>]*>/g, " ").replace(/\s+/g, " ").trim();
const iso = (value: unknown) => {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.valueOf()) ? parsed.toISOString() : null;
};

export function isValidYcSlug(value: string) {
  return /^[a-z0-9][a-z0-9._-]{0,119}$/i.test(value);
}

export function ycJobsUrl(slug: string) {
  return `${YC_ORIGIN}/companies/${encodeURIComponent(slug)}/jobs`;
}

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|quot|amp|lt|gt|apos|nbsp);/gi, (all, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === "quot") return "\"";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    const code = lower.startsWith("#x") ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    try { return String.fromCodePoint(code); } catch { return all; }
  });
}

function dataPageJson(html: string): unknown | undefined {
  const match = html.match(/\bdata-page\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  if (!match) return undefined;
  try {
    return JSON.parse(decodeEntities(match[1] ?? match[2] ?? ""));
  } catch {
    return undefined;
  }
}

const JOBS_KEY = /^(?:jobs?|job_?postings?|postings?|job_?listings?|open_?jobs?|openings?|open_?roles?)$/i;

function hasJobShape(value: unknown) {
  if (!isObject(value)) return false;
  return Boolean(text(value.title || value.name) &&
    (text(value.url || value.path || value.href) || text(value.id ?? value.jobId ?? value.job_id)));
}

type ArrayHit = { key: string; items: unknown[] };

function collectArrays(value: unknown, key: string, hits: ArrayHit[], depth = 0) {
  if (depth > 12) return;
  if (Array.isArray(value)) {
    hits.push({ key, items: value });
    for (const item of value) collectArrays(item, key, hits, depth + 1);
  } else if (isObject(value)) {
    for (const [childKey, child] of Object.entries(value)) {
      collectArrays(child, childKey, hits, depth + 1);
    }
  }
}

function slugify(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}

function locationText(raw: JsonRecord) {
  const value = raw.location ?? raw.locations ?? raw.prettyLocation ?? raw.pretty_location;
  if (Array.isArray(value)) {
    return value.map((item) => isObject(item) ? text(item.name || item.label) : text(item))
      .filter(Boolean).join(" / ");
  }
  return isObject(value) ? text(value.name || value.label) : text(value);
}

function toRawJob(raw: JsonRecord, slug: string): YcRawJob | null {
  const title = text(raw.title || raw.name);
  const rawUrl = text(raw.url || raw.path || raw.href || raw.absoluteUrl);
  let id = text(raw.id ?? raw.jobId ?? raw.job_id);
  let url = "";
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl, YC_ORIGIN);
      if (parsed.protocol === "https:") {
        parsed.hash = "";
        url = parsed.href;
        if (!id) {
          const last = parsed.pathname.replace(/\/+$/, "").split("/").pop() || "";
          id = last.split("-")[0];
        }
      }
    } catch {
      // Malformed URL: fall through to a constructed one when an id exists.
    }
  }
  if (!url && id) {
    url = `${YC_ORIGIN}/companies/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(id)}-${slugify(title)}`;
  }
  if (!title || !id || !url) return null;
  const location = locationText(raw);
  const workplace = text(raw.workplaceType || raw.workplace_type || raw.remoteType);
  const remote = raw.remote === true || raw.isRemote === true || raw.is_remote === true ||
    /^remote$/i.test(workplace) || /\bremote\b/i.test(location);
  const type = text(raw.type || raw.jobType || raw.job_type || raw.employmentType || raw.employment_type);
  const salary = text(raw.salaryRange || raw.salary_range || raw.salary);
  const equity = text(raw.equityRange || raw.equity_range || raw.equity);
  return {
    id,
    title,
    url,
    location,
    remote,
    employmentType: type,
    compensation: [salary, equity ? `${equity} equity` : ""].filter(Boolean).join(" + "),
    postedAt: iso(raw.createdAt || raw.created_at || raw.postedAt || raw.posted_at || raw.publishedAt),
    description: plain(raw.description || raw.descriptionHtml || raw.description_html || raw.blurb),
    department: text(raw.role || raw.department || raw.roleType),
  };
}

function dedupe(jobs: YcRawJob[]) {
  const seen = new Map<string, YcRawJob>();
  for (const job of jobs) if (!seen.has(job.id)) seen.set(job.id, job);
  return [...seen.values()];
}

function fromDataPage(page: unknown, slug: string, rawText: string): YcParseResult | null {
  const props = isObject(page) ? page.props : undefined;
  if (!isObject(props)) return null;
  const hits: ArrayHit[] = [];
  collectArrays(props, "props", hits);
  const shaped = hits.filter((hit) => hit.items.some(hasJobShape));
  if (shaped.length) {
    // Prefer an array whose key names jobs, then the longest.
    const best = [...shaped].sort((left, right) =>
      Number(JOBS_KEY.test(right.key)) - Number(JOBS_KEY.test(left.key)) ||
      right.items.length - left.items.length
    )[0];
    const parsed = best.items.map((item) => isObject(item) ? toRawJob(item, slug) : null);
    if (parsed.some((job) => !job)) {
      return {
        complete: false,
        reason: "data-page jobs array contained entries without title and id/url",
        source: "data-page",
        jobs: [],
      };
    }
    return {
      complete: true, reason: null, source: "data-page",
      jobs: dedupe(parsed as YcRawJob[]),
    };
  }
  const emptyJobs = hits.some((hit) => hit.items.length === 0 && JOBS_KEY.test(hit.key));
  if (emptyJobs) {
    if (!rawText.toLowerCase().includes(slug.toLowerCase())) {
      return {
        complete: false,
        reason: "data-page has an empty jobs array but does not mention the company slug",
        source: "data-page",
        jobs: [],
      };
    }
    return { complete: true, reason: null, source: "data-page", jobs: [] };
  }
  return null;
}

function fromJsonLd(html: string, slug: string): YcRawJob[] {
  const jobs: YcRawJob[] = [];
  for (const match of html.matchAll(
    /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  )) {
    let parsed: unknown;
    try { parsed = JSON.parse(match[1]); } catch { continue; }
    const visit = (value: unknown) => {
      if (Array.isArray(value)) { value.forEach(visit); return; }
      if (!isObject(value)) return;
      if (Array.isArray(value["@graph"])) value["@graph"].forEach(visit);
      const types = (Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]]).map(text);
      if (!types.some((type) => type.toLowerCase() === "jobposting")) return;
      const identifier = value.identifier;
      const address = isObject(value.jobLocation) ? value.jobLocation.address : undefined;
      const addr = isObject(address) ? address : {};
      const location = [text(addr.addressLocality), text(addr.addressRegion), text(addr.addressCountry)]
        .filter(Boolean).join(", ");
      const salary = isObject(value.baseSalary) && isObject(value.baseSalary.value)
        ? value.baseSalary.value : {};
      const job = toRawJob({
        id: isObject(identifier) ? identifier.value : identifier,
        title: value.title,
        url: value.url,
        location,
        remote: /telecommute/i.test(text(value.jobLocationType)),
        type: value.employmentType,
        salaryRange: salary.minValue !== undefined
          ? `${text(isObject(value.baseSalary) ? value.baseSalary.currency : "")} ${text(salary.minValue)}-${text(salary.maxValue)}`.trim()
          : "",
        createdAt: value.datePosted,
        description: value.description,
      }, slug);
      if (job) jobs.push(job);
    };
    visit(parsed);
  }
  return dedupe(jobs);
}

function fromAnchors(html: string, slug: string): YcRawJob[] {
  const jobs: YcRawJob[] = [];
  const pattern = /<a\b[^>]*?\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  for (const match of html.matchAll(pattern)) {
    let url: URL;
    try { url = new URL(decodeEntities(match[1]), YC_ORIGIN); } catch { continue; }
    if (url.protocol !== "https:" || !/^(?:www\.)?ycombinator\.com$/i.test(url.hostname)) continue;
    const parts = url.pathname.split("/").filter(Boolean);
    if (
      parts.length !== 4 || parts[0] !== "companies" || parts[2] !== "jobs" ||
      parts[1].toLowerCase() !== slug.toLowerCase()
    ) continue;
    const id = parts[3].split("-")[0];
    const title = plain(decodeEntities(match[2]));
    if (!id || !title) continue;
    url.search = "";
    url.hash = "";
    jobs.push({
      id, title, url: url.href, location: "", remote: false, employmentType: "",
      compensation: "", postedAt: null, description: "", department: "",
    });
  }
  return dedupe(jobs);
}

export function parseYcJobsPage(html: string, slug: string): YcParseResult {
  const page = dataPageJson(html);
  const dataPageResult = page === undefined
    ? null
    : fromDataPage(page, slug, JSON.stringify(page));
  if (dataPageResult?.complete && dataPageResult.jobs.length) return dataPageResult;
  const anchors = fromAnchors(html, slug);
  if (dataPageResult && !dataPageResult.complete) {
    // An unusable data-page may still be recoverable from independent markup.
    if (!anchors.length) return dataPageResult;
  } else if (dataPageResult) {
    // Clear empty array: any job anchors contradict it, so refuse to trust it.
    if (anchors.length) {
      return {
        complete: false,
        reason: "data-page reports zero jobs but the page links job postings",
        source: "none",
        jobs: [],
      };
    }
    return dataPageResult;
  }
  const jsonLd = fromJsonLd(html, slug);
  if (jsonLd.length) return { complete: true, reason: null, source: "json-ld", jobs: jsonLd };
  if (anchors.length) return { complete: true, reason: null, source: "anchors", jobs: anchors };
  return {
    complete: false,
    reason: page === undefined ? "no data-page, JSON-LD, or job anchors found" : "data-page has no recognizable jobs array",
    source: "none",
    jobs: [],
  };
}
