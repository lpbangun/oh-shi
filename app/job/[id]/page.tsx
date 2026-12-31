import type { Metadata } from "next";
import Link from "@/app/components/SiteLink";
import { notFound, permanentRedirect } from "next/navigation";
import { PostingLogo } from "@/app/home/PostingLogo";
import { countryMark } from "@/lib/job-normalization";
import { getJobById, getJobListingDates } from "@/lib/data";
import type { OldJob } from "@/lib/old-link-store";
import { getOldJob } from "@/lib/old-links";
import { jobMeta } from "@/lib/page-meta";
import { describeRequirements } from "@/lib/job-requirements";
import { jobType } from "@/lib/job-facts";
import "@/app/home/postings.css";

export const dynamic = "force-dynamic";

const dateFmt = (iso: string) =>
  new Date(iso).toLocaleDateString("en-GB", { timeZone: "America/New_York", day: "numeric", month: "long", year: "numeric" });

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const job = await getJobById(id).catch(() => null);
  if (job?.company) return jobMeta(job);
  return { title: "Posting | OH SHI", robots: { index: false } };
}

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = await getJobById(id);
  if (!job || !job.company) {
    const old = await getOldJob(id);
    if (!old) notFound();
    if (old.jobId && old.jobId !== id) permanentRedirect(`/job/${old.jobId}`);
    return <OldPosting job={old} />;
  }
  const open = job.status === "verified_open";
  const dates = await getJobListingDates(job);
  const first = new Date(dates.firstListedAt ?? job.firstSeenAt);
  const end = job.closedAt ? new Date(job.closedAt) : new Date();
  const days = Number.isNaN(first.valueOf()) ? null : Math.max(0, Math.floor((end.valueOf() - first.valueOf()) / 86_400_000));
  const rules = describeRequirements(job);
  const tiles: Array<[string, React.ReactNode]> = [
    ["Location", job.location || "Not stated"],
    ["Country", countryMark(job.location) || "Not stated"],
    ["Role family", job.roleFamily || "Other"],
    ["First listed", Number.isNaN(first.valueOf()) ? "Unknown" : dateFmt(first.toISOString())],
    ...(dates.shownAsNewAt ? [["Shown as new", dateFmt(dates.shownAsNewAt)] as [string, React.ReactNode]] : []),
    ...(dates.linkedinShownAsNewAt && dates.linkedinUrl
      ? [["Shown as new on LinkedIn", <a key="li" href={dates.linkedinUrl} target="_blank" rel="noreferrer">{dateFmt(dates.linkedinShownAsNewAt)}</a>] as [string, React.ReactNode]]
      : []),
    [open ? "Days open" : "Days it was open", days === null ? "Unknown" : `${days.toLocaleString("en-US")} ${days === 1 ? "day" : "days"}`],
    ["Work", job.remoteStatus || "See posting"],
    ["Type", jobType(job.employmentType) || "See posting"],
    ["Compensation", job.compensation || "Not stated"],
    ["Experience", job.minYearsExperience === 0 ? "The posting says that no experience is needed" : typeof job.minYearsExperience === "number" ? `${job.minYearsExperience}+ years` : "Not stated"],
    ["Visa sponsorship", sentence(rules.visa_sponsorship)],
    ["Who can apply", sentence(rules.citizenship_rule)],
    ["Source", <a key="s" href={job.canonicalUrl} target="_blank" rel="noreferrer">Read on the company&apos;s careers page</a>],
  ];
  return (
    <main className="a-wrap po-job">
      <div className="ph ph-roles">
      <Link href="/postings" className="po-back">&larr; All postings</Link>
      <header aria-labelledby="job-title">
        <div className="po-job-top">
          <PostingLogo domain={job.company.domain} name={job.company.name} />
          <Link href={`/company/${job.company.slug}`} className="po-job-company">{job.company.name}</Link>
          <span className={`a-pill po-job-status${open ? " a-pill-dark" : ""}`}>{open ? "Open" : job.status.replaceAll("_", " ")}</span>
        </div>
        <h1 id="job-title" className="a-h1 po-job-title">{job.title}</h1>
      </header>
      </div>
      <section className="po-tiles" aria-label="Posting facts">
        {tiles.map(([label, value]) => (
          <div className="po-tile" key={label}>
            <div className="a-mono">{label}</div>
            <div className="po-tile-v">{value}</div>
          </div>
        ))}
      </section>
      <div className="po-job-grid">
        <section className="a-card">
          <h2 className="a-h3">Tools and skills in the posting</h2>
          {job.skills?.length ? <ul className="po-skills">{job.skills.map((skill) => <li key={skill}>{skill}</li>)}</ul>
            : <p style={{ marginTop: 14 }}>We found none that we know by name.</p>}
          <p style={{ marginTop: 14 }}>We show facts from the posting. {job.company.name} describes the work, the team and the benefits on its own page.</p>
          <div className="po-cta">
            <a href={job.canonicalUrl} target="_blank" rel="noreferrer" className="a-btn">Read on the company&apos;s careers page</a>
            <Link href={`/api/v1/jobs/${job.id}`} className="a-link">Machine-readable record</Link>
          </div>
          <p className="a-small" style={{ marginTop: 16 }}>
            Last checked {new Date(job.lastVerifiedAt).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" })} ET.
            A listing counts as open only while its careers page still shows it.
          </p>
          {dates.firstListedBasis === "linkedin" && (
            <p className="a-small" style={{ marginTop: 8 }}>
              The first-listed date comes from LinkedIn: this job&apos;s LinkedIn number is older than a LinkedIn job posted on that date.
            </p>
          )}
          {(dates.shownAsNewAt || dates.linkedinShownAsNewAt) && (
            <p className="a-small" style={{ marginTop: 8 }}>
              {dates.shownAsNewAt
                ? <>The careers page updated this listing on {dateFmt(dates.shownAsNewAt)}, {dates.shownAsNewAfterDays} days after it was first listed. </>
                : null}
              Job sites such as LinkedIn show the latest update as the post date, so the job can look new.
              An update can be an automatic sync or a small edit. It does not show that the job is fake.
            </p>
          )}
        </section>
      </div>
    </main>
  );
}

/** A link from the first site to a posting that is not on this one. */
function OldPosting({ job }: { job: OldJob }) {
  return (
    <main className="a-wrap po-job">
      <div className="ph ph-roles">
      <Link href="/postings" className="po-back">&larr; All postings</Link>
      <h1 className="a-h1 po-job-title">{job.title}</h1>
      </div>
      <p className="a-lede" style={{ marginTop: 16 }}>OH SHI does not list this job at {job.companyName} now. The employer&apos;s own page shows if it is still open.</p>
      <div className="po-cta">
        <a href={job.url} target="_blank" rel="noreferrer" className="a-btn">Check the employer&apos;s page</a>
        {job.companySlug ? <Link href={`/company/${job.companySlug}`} className="a-link">Open jobs at {job.companyName}</Link> : null}
      </div>
    </main>
  );
}
