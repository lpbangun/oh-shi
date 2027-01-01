/**
 * Public job-board feeds for ATSes that startups use but the original adapter
 * set did not cover: Gem, Rippling, Breezy HR and BambooHR.
 *
 * None of these are versioned public APIs with a stability promise, so each
 * parser finds records by shape and treats anything it cannot read as an
 * incomplete payload (which never closes previously observed jobs). The source
 * health check (scripts/sources/health.ts) runs a known board per provider so a
 * shape change shows up as a red check instead of silently empty boards.
 */

export const EXTRA_ATS_PROVIDERS = ["gem", "rippling", "breezy", "bamboohr"] as const;
export type ExtraAtsProvider = typeof EXTRA_ATS_PROVIDERS[number];

export function isExtraAtsProvider(value: string): value is ExtraAtsProvider {
  return (EXTRA_ATS_PROVIDERS as readonly string[]).includes(value);
}

type JsonRecord = Record<string, unknown>;
const object = (value: unknown): JsonRecord =>
  value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
const text = (value: unknown) =>
  typeof value === "string" ? value.trim()
    : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
const SUBDOMAIN_SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/i;
const PATH_SLUG = /^[a-z0-9][a-z0-9._-]{0,119}$/i;

export function extraEndpoint(provider: ExtraAtsProvider, boardId: string) {
  const id = encodeURIComponent(boardId);
  if (provider === "gem") {
    if (!PATH_SLUG.test(boardId)) throw new Error("Invalid Gem board ID.");
    return `https://api.gem.com/job_board/v0/${id}/job_posts/`;
  }
  if (provider === "rippling") {
    if (!PATH_SLUG.test(boardId)) throw new Error("Invalid Rippling board ID.");
    return `https://api.rippling.com/platform/api/ats/v1/board/${id}/jobs`;
  }
  if (provider === "breezy") {
    if (!SUBDOMAIN_SLUG.test(boardId)) throw new Error("Invalid Breezy board ID.");
    return `https://${boardId.toLowerCase()}.breezy.hr/json`;
  }
  if (!SUBDOMAIN_SLUG.test(boardId)) throw new Error("Invalid BambooHR board ID.");
  return `https://${boardId.toLowerCase()}.bamboohr.com/careers/list`;
}

export type BambooHrEndedAccount = "expired" | "suspended" | "not found";

/**
 * BambooHR redirects a careers list to its account pages when the account
 * cannot serve the board: expired.php, suspended, or the main BambooHR site
 * for an unknown subdomain. Only those exact provider pages count; login
 * pages, maintenance pages and other HTML do not.
 */
export function bamboohrEndedAccount(boardId: string, finalUrl: string): BambooHrEndedAccount | null {
  let url: URL;
  try { url = new URL(finalUrl); } catch { return null; }
  if (url.protocol !== "https:" || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host === `${boardId.toLowerCase()}.bamboohr.com`) {
    if (url.pathname === "/settings/account/expired.php") return "expired";
    if (url.pathname === "/settings/account/suspended") return "suspended";
    return null;
  }
  if (host === "www.bamboohr.com" && url.pathname === "/") return "not found";
  return null;
}

export function extraCareersUrl(provider: ExtraAtsProvider, boardId: string) {
  const id = encodeURIComponent(boardId);
  if (provider === "gem") return `https://jobs.gem.com/${id}`;
  if (provider === "rippling") return `https://ats.rippling.com/${id}/jobs`;
  if (provider === "breezy") return `https://${boardId.toLowerCase()}.breezy.hr/`;
  return `https://${boardId.toLowerCase()}.bamboohr.com/careers`;
}

/** Board links on career pages, iframes and third-party posts. */
export function extraDetectionFromUrl(url: URL): { provider: ExtraAtsProvider; boardId: string } | null {
  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter(Boolean);
  const first = (() => {
    try { return decodeURIComponent(segments[0] || ""); } catch { return ""; }
  })();
  if (host === "jobs.gem.com" && PATH_SLUG.test(first)) return { provider: "gem", boardId: first };
  if (host === "api.gem.com" && segments[0] === "job_board" && segments[2] && PATH_SLUG.test(segments[2])) {
    return { provider: "gem", boardId: segments[2] };
  }
  if (host === "api.rippling.com") {
    // /platform/api/ats/v1/board/<slug>/jobs, as called by embedded widgets
    const index = segments.indexOf("board");
    const slug = index >= 0 ? segments[index + 1] : "";
    return slug && PATH_SLUG.test(slug) ? { provider: "rippling", boardId: slug } : null;
  }
  if (host === "ats.rippling.com" &&PATH_SLUG.test(first) && !["api", "static"].includes(first)) {
    // ats.rippling.com/<slug>/jobs and ats.rippling.com/en-GB/<slug>/jobs
    if (/^[a-z]{2}-[A-Z]{2}$/.test(first) && segments[1] && PATH_SLUG.test(segments[1])) {
      return { provider: "rippling", boardId: segments[1] };
    }
    return { provider: "rippling", boardId: first };
  }
  const breezy = host.match(/^([a-z0-9-]+)\.breezy\.hr$/);
  if (breezy && !["www", "app", "api", "marketplace"].includes(breezy[1])) {
    return { provider: "breezy", boardId: breezy[1] };
  }
  const bamboo = host.match(/^([a-z0-9-]+)\.bamboohr\.com$/);
  if (bamboo && !["www", "api", "app", "help", "marketplace", "partners"].includes(bamboo[1]) &&
    /^(?:careers|jobs)$/i.test(first)) {
    return { provider: "bamboohr", boardId: bamboo[1] };
  }
  return null;
}

/** Same pattern style as ATS_HOST_URL: finds board URLs inside inline JS. */
export const EXTRA_ATS_HOST_URL_SOURCE =
  "jobs\\.gem\\.com|ats\\.rippling\\.com|[a-z0-9-]+\\.breezy\\.hr|[a-z0-9-]+\\.bamboohr\\.com\\/(?:careers|jobs)";

export type ExtraRawJob = {
  externalId: string;
  title: string;
  department: string;
  location: string;
  remote: boolean;
  employmentType: string;
  compensation: string;
  url: string;
  publishedAt: string | null;
  description: string;
  country?: string;
};

function records(provider: ExtraAtsProvider, payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload;
  const root = object(payload);
  for (const key of provider === "bamboohr" ? ["result", "jobs"] : ["jobs", "job_posts", "results", "data", "items"]) {
    if (Array.isArray(root[key])) return root[key] as unknown[];
  }
  return null;
}

function labels(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap(labels);
  const item = object(value);
  const direct = text(item.label) || text(item.name) || text(item.title);
  if (direct) return [direct];
  const parts = [text(item.city), text(item.state) || text(item.region), text(item.country) || text(item.countryName)]
    .filter(Boolean);
  return parts.length ? [parts.join(", ")] : [];
}

function countryCode(value: unknown): string | undefined {
  const item = object(value);
  const raw = text(object(item.country).id) || text(item.countryCode) || text(item.country_code) ||
    text(object(item.atsLocation).country) || text(item.country);
  if (/^(?:US|USA|United States)$/i.test(raw)) return "US";
  if (/^(?:CA|Canada)$/i.test(raw)) return "CA";
  return undefined;
}

function rawJob(provider: ExtraAtsProvider, boardId: string, raw: unknown): ExtraRawJob | null {
  const job = object(raw);
  if (provider === "gem") {
    const externalId = text(job.id);
    const title = text(job.title) || text(job.name);
    const url = text(job.absolute_url) || text(job.url) || text(job.job_url);
    if (!externalId || !title) return null;
    const location = [...labels(job.location), ...labels(job.offices), ...labels(job.locations)];
    return {
      externalId, title,
      department: labels(job.departments).concat(labels(job.department)).join(", "),
      location: [...new Set(location)].join("; "),
      remote: /remote/i.test(location.join(" ")) || /remote/i.test(text(job.location_type) || text(job.workplace_type)),
      employmentType: text(job.employment_type),
      compensation: "",
      url: url || `${extraCareersUrl("gem", boardId)}/${encodeURIComponent(externalId)}`,
      publishedAt: text(job.first_published_at) || text(job.published_at) || text(job.updated_at) || null,
      description: text(job.content_plain) || text(job.content) || text(job.description),
      country: countryCode(object(job.location)),
    };
  }
  if (provider === "rippling") {
    const externalId = text(job.uuid) || text(job.id);
    const title = text(job.name) || text(job.title);
    if (!externalId || !title) return null;
    const location = [...labels(job.workLocation), ...labels(job.workLocations), ...labels(job.locations)];
    return {
      externalId, title,
      department: labels(job.department).join(", "),
      location: [...new Set(location)].join("; "),
      remote: /remote/i.test(location.join(" ")),
      employmentType: labels(job.employmentType).join(", "),
      compensation: "",
      url: text(job.url) || `${extraCareersUrl("rippling", boardId)}/${encodeURIComponent(externalId)}`,
      publishedAt: text(job.createdOn) || text(job.created_at) || null,
      description: text(job.description),
    };
  }
  if (provider === "breezy") {
    const externalId = text(job.id) || text(job.friendly_id);
    const title = text(job.name) || text(job.title);
    if (!externalId || !title) return null;
    const location = object(job.location);
    const locationLabels = [...labels(location), ...labels(job.locations)];
    return {
      externalId, title,
      department: text(job.department),
      location: [...new Set(locationLabels)].join("; "),
      remote: location.is_remote === true || /remote/i.test(locationLabels.join(" ")),
      employmentType: labels(job.type).join(", "),
      compensation: text(job.salary),
      url: text(job.url) || `${extraCareersUrl("breezy", boardId)}p/${encodeURIComponent(text(job.friendly_id) || externalId)}`,
      publishedAt: text(job.published_date) || null,
      description: text(job.description),
      country: countryCode(location),
    };
  }
  const externalId = text(job.id);
  const title = text(job.jobOpeningName) || text(job.title);
  if (!externalId || !title) return null;
  const location = object(job.location);
  const ats = object(job.atsLocation);
  const locationLabel = [text(location.city) || text(ats.city), text(location.state) || text(ats.state) || text(ats.province), text(ats.country)]
    .filter(Boolean).join(", ");
  return {
    externalId, title,
    department: text(job.departmentLabel),
    location: locationLabel,
    remote: job.isRemote === true || text(job.locationType) === "1",
    employmentType: text(job.employmentStatusLabel),
    compensation: "",
    url: `${extraCareersUrl("bamboohr", boardId)}/${encodeURIComponent(externalId)}`,
    publishedAt: null,
    description: "",
    country: countryCode({ country: text(ats.country) }),
  };
}

/** Raw jobs, or null when the payload is not a board snapshot we can trust. */
export function parseExtraBoard(provider: ExtraAtsProvider, boardId: string, payload: unknown): ExtraRawJob[] | null {
  const list = records(provider, payload);
  if (!list) return null;
  const jobs = new Map<string, ExtraRawJob>();
  for (const raw of list) {
    const job = rawJob(provider, boardId, raw);
    // One unreadable record means the shape moved: refuse the whole snapshot.
    if (!job || !/^https:\/\//.test(job.url)) return null;
    // Rippling (and sometimes Gem) list one posting once per location.
    const prior = jobs.get(job.externalId);
    if (prior) {
      if (prior.title !== job.title) return null;
      prior.location = [...new Set([...prior.location.split("; "), ...job.location.split("; ")].filter(Boolean))].join("; ");
      prior.remote ||= job.remote;
      prior.country ||= job.country;
      continue;
    }
    jobs.set(job.externalId, { ...job });
  }
  return [...jobs.values()];
}
