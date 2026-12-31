import type { Metadata } from "next";
import Link from "@/app/components/SiteLink";
import { companyMeta } from "@/lib/page-meta";
import { env } from "cloudflare:workers";
import { formatAmount, getCompanyOutlook, roundLabel, sourceLabel, type CompanyOutlook } from "@/lib/raises-view";
import "../../home/raises.css";
import { notFound } from "next/navigation";
import { getChangesForCompany, getCompanyBySlug, getJobsForCompany } from "@/lib/data";
import { countryMark } from "@/lib/job-normalization";
import { companyScoreReceipts } from "@/lib/hiring-score";
import { stageWithYear } from "@/lib/stage-label";
import { isBoardTracked } from "@/lib/tracked-boards";
import { afterRaise } from "@/lib/radar/after-raise";
import type { NextRolesForecast } from "@/lib/radar/next-roles";
import type { Job } from "@/lib/types";
import { postingKind } from "@/lib/posting-kind";
import "../../home/longopen.css";
import { HeroLogo } from "../../home/HeroLogo";
import { ageSplit, getCompanySource, providerLabel } from "@/lib/home/company-page";
import { boardLabel } from "@/lib/home/how-it-works";
import { shortDate } from "@/lib/home/long-open";

export const dynamic = "force-dynamic";

const nf = new Intl.NumberFormat("en-US");

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const company = await getCompanyBySlug((await params).slug).catch(() => null);
  return company ? companyMeta(company) : { title: "Company | OH SHI", robots: { index: false } };
}

export default async function CompanyPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const company = await getCompanyBySlug(slug);
  if (!company) notFound();
  const [jobs, changes, source] = await Promise.all([
    getJobsForCompany(company.id),
    getChangesForCompany(company.id),
    getCompanySource(company.id).catch(() => null),
  ]);
  const outlook = await getCompanyOutlook(env.DB, company.domain).catch((): CompanyOutlook | null => null);
  // "General application" and talent pools are not one opening: they get their own section.
  const kindOf = (job: (typeof jobs)[number]) => job.postingKind ?? postingKind(job.title);
  const pitches = jobs.filter((job) => job.status === "verified_open" && !["role", "on_call"].includes(kindOf(job)));
  const onCall = jobs.filter((job) => job.status === "verified_open" && kindOf(job) === "on_call");
  const roleJobs = jobs.filter((job) => kindOf(job) === "role");
  const receipts = companyScoreReceipts(
    company,
    roleJobs,
    changes,
    new Date().toISOString(),
    isBoardTracked(company.id)
  );
  const openJobs = roleJobs.filter((job) => job.status === "verified_open");
  const closedJobs = roleJobs.filter((job) => job.status !== "verified_open");
  const split = ageSplit(openJobs);
  // The round on a Form D raise is only estimated from its amount, so it never
  // replaces a round that a source states.
  const outlookRaise = outlook?.raise ?? null;
  const raise = outlookRaise?.roundInferred && company.latestFundingDate ? null : outlookRaise;
  const raiseValue = raise ? `${formatAmount(raise.amountUsd)} ${raise.roundInferred || raise.roundType === "unknown" ? "raise" : roundLabel(raise.roundType)}` : company.latestFundingLabel || "Not published";
  const raiseDate = raise ? raise.announcedOn : company.latestFundingDate || "";
  const raiseSub = /^\d{4}-\d{2}-\d{2}/.test(raiseDate)
    ? new Date(`${raiseDate.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : raiseDate;
  const sourceValue = source ? `via ${providerLabel(source.provider)}` : "No board read yet";
  const segments = [
    { n: split.under90, c: "var(--age-0)", l: "Under 90 days" },
    { n: split.d90to180, c: "var(--age-1)", l: "90 to 180 days" },
    { n: split.d180to365, c: "var(--age-2)", l: "180 to 365 days" },
    { n: split.over365, c: "var(--age-3)", l: "Over a year" },
  ];

  return (
    <main className="a-company">
      <div className="a-wrap co-wrap">
        <div className="ph ph-companies">
        <Link href="/companies" className="a-link co-back">Back to all companies</Link>
        <header className="co-head" aria-labelledby="company-name">
          <HeroLogo domain={company.domain} name={company.name} size={64} />
          <div className="co-head-copy">
            <h1 className="a-h1" id="company-name">{company.name}</h1>
            <a className="co-domain a-mono" href={company.sourceUrl || `https://${company.domain}`} target="_blank" rel="noreferrer">{company.domain}</a>
            {company.description ? <p className="a-lede co-desc">{company.description}</p> : null}
            <div className="co-actions">
              <a href={company.careersUrl} target="_blank" rel="noreferrer" className="a-btn">Open careers page</a>
              <Link href={`/api/v1/companies/${company.id}`} className="co-data">Data for agents (JSON)</Link>
            </div>
          </div>
        </header>
        </div>

        <div className="co-tiles">
          <div className="a-card co-tile"><span className="a-mono co-k">Open roles</span><span className="a-num a-num-m">{nf.format(openJobs.length)}</span><span className="a-small">tracked at {company.name}</span></div>
          <div className="a-card co-tile"><span className="a-mono co-k">Latest raise</span><span className="co-v">{raiseValue}</span><span className="a-small">{raiseSub || "No date published"}</span></div>
          <div className="a-card co-tile"><span className="a-mono co-k">Careers source</span><span className="co-v">{sourceValue}</span><span className="a-small">{source ? boardLabel(source.careersUrl) : "Roles are not read from a board"}</span></div>
          <div className="a-card co-tile"><span className="a-mono co-k">Profile</span><span className="co-v">{company.sector}</span><span className="a-small">{[stageWithYear(company) || "Stage not published", company.employeeRange, company.headquarters].filter(Boolean).join(" · ")}</span></div>
        </div>

        <section className="a-card co-age" aria-labelledby="co-age-title">
          <div className="a-card-head"><h2 className="a-h3" id="co-age-title">How long its open roles have been listed</h2></div>
          {split.total ? (
            <>
              <div className="lo-seg" role="img" aria-label={segments.map((item) => `${item.l}: ${item.n}`).join(", ")}>
                {segments.filter((item) => item.n > 0).map((item) => <span key={item.l} style={{ flex: item.n, background: item.c }} />)}
              </div>
              <ul className="lo-legend a-mono co-legend">
                {segments.map((item) => <li key={item.l}><i style={{ background: item.c }} />{item.l} <b>{item.n}</b></li>)}
              </ul>
              <p className="a-small">Share listed more than 180 days ago: {Math.round(((split.d180to365 + split.over365) / split.total) * 100)}% of {split.total} open roles. A role can stay open for good reasons, so treat this as a place to look, not a verdict.</p>
            </>
          ) : (
            <p className="a-small">{split.skipped ? "Most of this company\u2019s roles share a single publish date, so listing ages are not shown." : "No open roles with a usable listing date."}</p>
          )}
        </section>

        <section aria-labelledby="co-roles-title" className="a-card co-roles">
          <div className="a-card-head"><h2 className="a-h3" id="co-roles-title">Open roles</h2><span className="a-mono a-muted">{openJobs.length} tracked</span></div>
          <div className="co-list co-fold">
            {openJobs.slice(0, 20).map((job, index) => <CompanyJobRow key={job.id} job={job} late={index >= PHONE_ROLES} />)}
            {openJobs.length > PHONE_ROLES ? <PhoneMore label={`Show ${Math.min(openJobs.length, 20) - PHONE_ROLES} more open roles`} /> : null}
            {openJobs.length > 20 ? (
              <details className="co-more">
                <summary className="a-btn a-btn-ghost">Show the other {openJobs.length - 20} open roles</summary>
                {openJobs.slice(20).map((job) => <CompanyJobRow key={job.id} job={job} />)}
              </details>
            ) : null}
            {openJobs.length === 0 && <p className="a-small">No U.S.-eligible jobs are currently verified open. This company remains on signal watch.</p>}
          </div>
          {pitches.length ? (
            <>
              <h3 className="co-closed-h a-mono a-muted">Open to pitches ({pitches.length})</h3>
              <p className="a-small">
                {company.name} invites people to apply without a listed role. Tell them what you want to do.
                These posts are not counted as open roles, and their age is not counted as a long-open role.
              </p>
              <div className="co-list">{pitches.map((job) => <CompanyJobRow key={job.id} job={job} />)}</div>
            </>
          ) : null}
          {onCall.length ? (
            <>
              <h3 className="co-closed-h a-mono a-muted">Freelance and on-call work ({onCall.length})</h3>
              <p className="a-small">These posts are not counted as open roles.</p>
              <div className="co-list">{onCall.map((job) => <CompanyJobRow key={job.id} job={job} />)}</div>
            </>
          ) : null}
          {closedJobs.length ? (
            <>
              <h3 className="co-closed-h a-mono a-muted">Closed ({closedJobs.length})</h3>
              <div className="co-list co-closed">{closedJobs.map((job) => <CompanyJobRow key={job.id} job={job} />)}</div>
            </>
          ) : null}
        </section>

        {outlook ? <HiringOutlook outlook={outlook} /> : null}

        <aside className="evidence-card co-evidence co-fold">
          <span className="eyebrow">EVIDENCE RECEIPT</span>
          <h2>Why these scores?</h2>
          <p>Every point is derived from the records below. Hiring signal measures momentum; confidence measures the evidence behind it.</p>
          <dl>
            {receipts.hiring.components.map((component) => (
              <div key={component.name} className="co-late">
                <dt>{component.name}</dt>
                <dd>{component.points}/{component.max}</dd>
              </div>
            ))}
            <div><dt>Hiring signal total</dt><dd><b>{receipts.hiring.value}/100</b></dd></div>
          </dl>
          <dl style={{ marginTop: 18 }}>
            {receipts.evidence.components.map((component) => (
              <div key={component.name} className="co-late">
                <dt>{component.name}</dt>
                <dd>{component.points}/{component.max}</dd>
              </div>
            ))}
            <div><dt>Confidence total</dt><dd><b>{receipts.evidence.value}/100</b></dd></div>
            <div><dt>Status</dt><dd>{company.lifecycleStatus}</dd></div>
            <div><dt>Funding mode</dt><dd>{company.fundingMode}</dd></div>
            <div><dt>Source</dt><dd><a href={company.sourceUrl} target="_blank" rel="noreferrer">{company.domain}</a></dd></div>
          </dl>
          <PhoneMore label="Show how the points add up" />
        </aside>

        <section className="company-timeline co-fold" aria-labelledby="evidence-trail-heading">
          <div className="section-heading compact"><h2 id="evidence-trail-heading">Evidence trail</h2></div>
          {changes.length ? changes.map((change, index) => <article key={change.id} className={index >= PHONE_RECORDS ? "co-late" : undefined}><time>{new Date(change.occurredAt).toLocaleDateString("en-US", { timeZone: "UTC" })}</time><div><strong>{change.title}</strong><p>{change.description}</p></div><a href={change.sourceUrl} target="_blank" rel="noreferrer">Source</a></article>) : <p className="empty-state">No recorded changes for this company yet.</p>}
          {changes.length > PHONE_RECORDS ? <PhoneMore label={`Show ${changes.length - PHONE_RECORDS} more records`} /> : null}
        </section>
      </div>
    </main>
  );
}

// A phone shows the first rows of a long list. This button, which only a phone shows, opens the rest.
const PHONE_ROLES = 8;
const PHONE_RECORDS = 5;
const PhoneMore = ({ label }: { label: string }) => (
  <details className="co-more co-phone-more"><summary className="a-btn a-btn-ghost">{label}</summary></details>
);

function CompanyJobRow({ job, late = false }: { job: Job; late?: boolean }) {
  const listed = job.publishedAt || job.firstSeenAt;
  return (
    <Link href={`/job/${job.id}`} className={late ? "co-row co-late" : "co-row"}>
      <div className="co-row-main">
        <span className="co-row-title">{job.title}</span>
        <span className="co-row-sub">{countryMark(job.location) ? <span className="a-country">{countryMark(job.location)}</span> : null}{job.location}</span>
      </div>
      <span className="a-pill co-row-fam">{job.roleFamily}</span>
      <span className="a-mono co-row-date"><span className="co-row-first">first listed </span>{shortDate(listed)}</span>
    </Link>
  );
}

const POSTING_LABELS: Record<string, string> = {
  open_over_60_days: "Open more than 60 days",
  open_over_90_days: "Open more than 90 days",
  reposts_180_days: "Reposted roles (180 days)",
  days_since_new_role: "Days since last new role",
  headcount_vs_openings: "Headcount trend vs openings",
  open_jobs: "Open roles",
};
const POSTING_SUMMARY: Record<string, string> = {
  fresh: "Postings look recent",
  mixed: "Mixed posting age",
  "stale-heavy": "Many long-open or repeated postings",
  "insufficient data": "Not enough open roles to score",
};
const CONFIDENCE_LABEL: Record<string, string> = { low: "Low", medium: "Medium", high: "High" };

const longDate = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
const compared = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function NextRoles({ forecast }: { forecast: NextRolesForecast }) {
  const early = forecast.early_signal;
  return (
    <div className="a-card rb-ocard is-wide nr">
      <div className="nr-head">
        <h3 className="a-h3">Most probable next types of role</h3>
        <span className="a-mono a-muted">new posts by {longDate(forecast.period!.to)}</span>
      </div>
      <ol className="nr-list">
        {forecast.roles.map((item) => (
          <li key={item.role} className="nr-row">
            <span className="a-num nr-pct">{item.percent}</span>
            <div>
              <b className="nr-role">{item.role}</b>
              {item.examples ? <p className="a-small">For example: {item.examples}</p> : null}
              <p>{item.reason}</p>
            </div>
            <span className="nr-typical">{compared(item.compared_with_typical)}</span>
          </li>
        ))}
      </ol>
      {early ? (
        <div className="nr-early">
          <span className="a-pill">Early signal, weak evidence</span>
          {forecast.roles.some((item) => item.role === early.role)
            ? <p><b>{early.role}</b>, in the list above, has no open job at this company yet.</p>
            : <p><b>{early.role}</b>: {early.percent}. {early.reason} {compared(early.compared_with_typical)}.</p>}
        </div>
      ) : null}
      <p className="a-small">{forecast.note} <Link href="/how-it-works#next-roles">How we test this</Link></p>
    </div>
  );
}

function HiringOutlook({ outlook }: { outlook: CompanyOutlook }) {
  const { raise, expected, nextRoles, posting } = outlook;
  const window = expected?.window;
  const hasExpected = Boolean(expected && expected.status !== "no_recent_raise" && (window || expected.status === "hiring"));
  const hasPosting = Boolean(posting && posting.receipts?.length);
  const hasForecast = nextRoles?.status === "forecast";
  const similar = afterRaise(raise, new Date());
  if (!raise && !hasExpected && !hasForecast && !hasPosting) return null;
  return (
    <section className="rb-outlook" aria-labelledby="hiring-outlook-heading">
      <div className="rb-outlook-head">
        <h2 className="a-h2" id="hiring-outlook-heading">Hiring outlook</h2>
        {outlook.computedAt ? <span className="a-mono a-muted">Computed {outlook.computedAt.slice(0, 10)}</span> : null}
      </div>
      <div className="rb-outlook-grid">
        {hasForecast ? <NextRoles forecast={nextRoles!} /> : null}
        {raise ? (
          <div className="a-card rb-ocard">
            <span className="a-mono rb-k">{raise.roundInferred ? "Latest SEC filing" : "Latest raise"}</span>
            <div className="a-num rb-ocard-big">{formatAmount(raise.amountUsd)}</div>
            <p style={{ marginTop: 12 }}>
              {raise.roundInferred || raise.roundType === "unknown" ? "Round not stated" : roundLabel(raise.roundType)} · {raise.announcedOn}
              {raise.confirmed ? " · confirmed" : ""}
              {" "}<a href={raise.receiptUrl} target="_blank" rel="noreferrer">{sourceLabel(raise.sourceKind)}</a>
            </p>
          </div>
        ) : null}
        {raise && similar ? (
          <div className="a-card rb-ocard">
            <span className="a-mono rb-k">Usual after a {roundLabel(raise.roundType)} raise</span>
            <ul>
              {similar.posted.map(([role, companies]) => <li key={role}><b>{role}</b>: {companies} of {similar.companies} companies</li>)}
            </ul>
            <p className="a-small">Types of role that other startups posted in the 30 days after this round. Small sample. This is not a forecast for this company.</p>
          </div>
        ) : null}
        {hasExpected && expected ? (
          <div className="a-card rb-ocard">
            <span className="a-mono rb-k">Expected window</span>
            <p>
              {expected.status === "hiring"
                ? "Roles have been posted since this raise."
                : expected.status === "quiet"
                  ? `No postings seen after the expected window (${window?.start} to ${window?.end}).`
                  : `Likely posts between ${window?.start} and ${window?.end}.`}
            </p>
            <p className="a-small">Basis: {expected.basis || "n/a"} (n={expected.sampleSize}) · Confidence {CONFIDENCE_LABEL[expected.confidence] || expected.confidence}</p>
          </div>
        ) : null}
        {hasPosting && posting ? (
          <div className="a-card rb-ocard">
            <span className="a-mono rb-k">Posting health</span>
            <div className="a-num rb-ocard-big">{posting.score === null ? "n/a" : `${posting.score}/100`}</div>
            <p style={{ marginTop: 12 }}>{POSTING_SUMMARY[posting.label] || posting.label}</p>
            <p className="a-small">Higher means more long-open or repeated postings. Observations, not a judgement of any single role.</p>
          </div>
        ) : null}
        {hasPosting && posting ? (
          <div className="a-card rb-ocard is-wide">
            <div className="rb-receipts">
              {posting.receipts.map((receipt) => (
                <div className="rb-receipt" key={receipt.metric}>
                  <span className="a-mono">{POSTING_LABELS[receipt.metric] || receipt.metric.replaceAll("_", " ")}</span>
                  <b>{String(receipt.value)}</b>
                  <p>{receipt.detail}</p>
                  {receipt.examples?.length ? <div className="rb-receipt-links">{receipt.examples.map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer">receipt {index + 1}</a>)}</div> : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
