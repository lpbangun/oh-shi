import type { Metadata } from "next";

const PREVIEW_IMAGE = { url: "/og.jpg", width: 1200, height: 630, alt: "OH SHI: startup jobs and hiring signals" };

/** The same title and text for the browser tab, search results and link previews. */
export function pageMeta({ title, description, path, index = true }: {
  title: string; description: string; path: string; index?: boolean;
}): Metadata {
  const full = title.includes("OH SHI") ? title : `${title} | OH SHI`;
  return {
    title: full,
    description,
    alternates: { canonical: path },
    ...(index ? {} : { robots: { index: false } }),
    openGraph: { title: full, description, type: "website", siteName: "OH SHI", url: path, images: [PREVIEW_IMAGE] },
    twitter: { card: "summary_large_image", title: full, description, images: [PREVIEW_IMAGE.url] },
  };
}

const known = (value: string | null | undefined) =>
  value && !/^(?:not published|unknown|see posting|other)$/i.test(value) ? value : null;
const list = (values: Array<string | null | undefined>) => values.map(known).filter(Boolean).join(" · ");

export function jobMeta(job: {
  id: string; title: string; location: string; remoteStatus: string; compensation: string; status: string;
  publishedAt?: string | null; company?: { name: string; stage: string } | null;
}) {
  const company = job.company?.name || "a startup";
  const open = job.status === "verified_open";
  const posted = job.publishedAt ? `Posted ${job.publishedAt.slice(0, 10)}` : null;
  return pageMeta({
    title: `${job.title} at ${company}`,
    description: open
      ? list([job.location, job.remoteStatus, job.compensation, job.company?.stage, posted, `Read from ${company}'s own job board`])
      : `This job at ${company} is closed.`,
    path: `/job/${job.id}`,
    index: open,
  });
}

export function companyMeta(company: {
  slug: string; name: string; sector: string; stage: string; latestFundingLabel: string; openJobCount: number;
}) {
  const jobs = company.openJobCount === 1 ? "1 open job" : `${company.openJobCount} open jobs`;
  return pageMeta({
    title: `${company.name}: ${jobs}`,
    description: list([`${jobs} at ${company.name}`, company.sector, company.stage,
      known(company.latestFundingLabel) && `Latest raise: ${company.latestFundingLabel}`, "Hiring history and signals"]),
    path: `/company/${company.slug}`,
  });
}

const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const SITEMAP_LIMIT = 50_000;

export function sitemapXml(origin: string, pages: Array<{ path: string; changed?: string | null }>) {
  const rows = pages.slice(0, SITEMAP_LIMIT).map(({ path, changed }) =>
    `<url><loc>${escapeXml(new URL(path, origin).href)}</loc>${/^\d{4}-\d\d-\d\d/.test(changed || "") ? `<lastmod>${changed!.slice(0, 10)}</lastmod>` : ""}</url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows.join("\n")}\n</urlset>\n`;
}
