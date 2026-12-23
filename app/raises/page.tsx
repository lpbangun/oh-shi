import { pageMeta } from "@/lib/page-meta";
import Link from "next/link";
import { env } from "cloudflare:workers";
import {
  PAGE_SIZE, formatAmount, hiringStatusText, listRaisesView, roundLabel, sourceLabel,
  type RaiseStage, type RaiseView,
} from "@/lib/raises-view";
import { lastGood } from "@/lib/home/last-good";
import { RaiseLogo } from "../home/RaisesAccordion";
import "../home/raises.css";

export const dynamic = "force-dynamic";

export const metadata = pageMeta({
  title: "Recent raises",
  description: "US and Canada startup funding rounds from the last 30 days, with receipts and the hiring status of each company.",
  path: "/raises",
});

const DAY_OPTIONS = [7, 30, 90];
const STAGES: Array<[RaiseStage, string]> = [["all", "All rounds"], ["early", "Early (pre-seed, seed, A)"], ["late", "Late (B and later)"]];

/** First page of each time window and round type; up to 5 minutes old. Searches and later pages are always read. */
const firstPages = new Map(DAY_OPTIONS.flatMap((days) => STAGES.map(([stage]) => [
  `${days} ${stage}`,
  lastGood(() => listRaisesView(env.DB, { days, stage, q: "", offset: 0 }), 5 * 60_000),
] as const)));

type Params = { days?: string; stage?: string; jobs?: string; q?: string; offset?: string };

function href(state: { days: number; stage: RaiseStage; q: string; offset: number; withJobs: boolean }) {
  const params = new URLSearchParams();
  if (state.days !== 30) params.set("days", String(state.days));
  if (state.stage !== "all") params.set("stage", state.stage);
  if (state.withJobs) params.set("jobs", "1");
  if (state.q) params.set("q", state.q);
  if (state.offset > 0) params.set("offset", String(state.offset));
  const query = params.toString();
  return query ? `/raises?${query}` : "/raises";
}

function shortDate(iso: string) {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]}`;
}

function CompanyCell({ raise }: { raise: RaiseView }) {
  const label = raise.companySlug ? <Link href={`/company/${raise.companySlug}`}>{raise.companyName}</Link> : <>{raise.companyName}</>;
  return (
    <div role="cell" className="rb-cell-co">
      <RaiseLogo domain={raise.companyDomain} name={raise.companyName} />
      <span>
        {label}
        {raise.companyDomain ? <span className="rb-sub">{raise.companyDomain}</span> : null}
      </span>
    </div>
  );
}

/** The newest jobs of the company. "Not found yet" says nothing about the company: we may not know its careers page. */
function OpenJobs({ raise }: { raise: RaiseView }) {
  const { count, newest } = raise.jobs;
  if (count && raise.companySlug) return (
    <div role="cell" className="rb-hiring rb-jobs">
      <ul>{newest.map((job) => <li key={job.id}><Link href={`/job/${job.id}`}>{job.title}</Link></li>)}</ul>
      <Link className="rb-jobs-all" href={`/company/${raise.companySlug}`}>{count === 1 ? "See the open job" : `See all ${count} open jobs`} <span aria-hidden="true">→</span></Link>
    </div>
  );
  return (
    <div role="cell" className="rb-hiring">
      No open jobs found yet
      {raise.hiring.kind === "expected" ? <span className="rb-sub">{hiringStatusText(raise.hiring)}</span> : null}
      {raise.companyDomain ? <a className="rb-site" href={`https://${raise.companyDomain}`} target="_blank" rel="noreferrer">Look at {raise.companyDomain}</a> : null}
    </div>
  );
}

function RaiseTable({ raises, label }: { raises: RaiseView[]; label: string }) {
  return (
    <div className="rb-table" role="table" aria-label={label}>
      <div className="rb-thead" role="row">
        <span role="columnheader">Company</span><span role="columnheader">Round</span><span role="columnheader">Amount</span>
        <span role="columnheader">Announced</span><span role="columnheader">Source</span><span role="columnheader">Open jobs</span>
      </div>
      {raises.map((raise) => (
        <div className="rb-tr" role="row" key={raise.id}>
          <CompanyCell raise={raise} />
          <div role="cell" className="rb-round">
            {roundLabel(raise.roundType)}
            {raise.roundInferred ? <span className="rb-sub" title="Round estimated from the amount" style={{ display: "inline", marginLeft: 6 }}>est.</span> : null}
          </div>
          <div role="cell" className="a-num rb-amount">{formatAmount(raise.amountUsd)}</div>
          <div role="cell"><time className="a-mono rb-date" dateTime={raise.announcedOn} title={raise.announcedOn}>{shortDate(raise.announcedOn)}</time></div>
          <div role="cell" className="rb-src">
            <a href={raise.receiptUrl} target="_blank" rel="noreferrer">{sourceLabel(raise.sourceKind)}</a>
            {raise.confirmed ? <span className="a-pill rb-confirmed" title="Confirmed by a second source">confirmed</span> : null}
          </div>
          <OpenJobs raise={raise} />
        </div>
      ))}
    </div>
  );
}

export default async function RaisesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const requestedDays = Number(params.days);
  const days = DAY_OPTIONS.includes(requestedDays) ? requestedDays : 30;
  const stage: RaiseStage = params.stage === "early" || params.stage === "late" ? params.stage : "all";
  const q = (params.q || "").trim().slice(0, 80);
  const offset = Math.max(0, Math.floor(Number(params.offset)) || 0);

  const withJobs = params.jobs === "1";
  const state = { days, stage, q, offset, withJobs };
  const firstPage = !q && !withJobs && offset === 0 ? firstPages.get(`${days} ${stage}`) : undefined;
  const found = await (firstPage ? firstPage() : listRaisesView(env.DB, state)).catch((error) => {
    console.error("Raises could not load.", error);
    return null;
  });
  const { raises, hasMore } = found ?? { raises: [], hasMore: false };
  // The first page starts with the companies that a job seeker can apply to today.
  const hiringNow = firstPage && found?.withJobs
    ? await listRaisesView(env.DB, { ...state, withJobs: true, limit: 6 }).then((page) => page.raises, () => [])
    : [];
  const jobsNote = found && !withJobs ? `${found.withJobs} of these ${found.total} raises have open jobs here.` : null;

  return (
    <main className="a-wrap rb-page">
      <header className="ph ph-raises">
      <Link href="/" className="rb-back">&larr; Back to open jobs</Link>
      <h1 className="a-h1">Who raised recently</h1>
      <p className="a-lede">
        US and Canada funding rounds, newest first. Each row links to its source, and to the open jobs that we
        found on the company&rsquo;s own careers page. {jobsNote} We still look for the careers pages of the others. Also available as <Link href="/api/v1/raises">JSON</Link>.
      </p>
      </header>

      <div className="rb-controls">
        <form action="/raises" method="get" className="rb-search" role="search" aria-label="Filter raises">
          <input type="hidden" name="days" value={days} />
          {stage !== "all" ? <input type="hidden" name="stage" value={stage} /> : null}
          {withJobs ? <input type="hidden" name="jobs" value="1" /> : null}
          <input className="a-input" name="q" defaultValue={q} placeholder="Search by company or domain" aria-label="Search raises by company" />
          <button type="submit" className="a-btn">Search</button>
        </form>
        <nav className="rb-chips" aria-label="Time window">
          {DAY_OPTIONS.map((value) => (
            <Link key={value} href={href({ ...state, days: value, offset: 0 })} className={value === days ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={value === days ? "true" : undefined}>
              Last {value} days
            </Link>
          ))}
        </nav>
        <nav className="rb-chips" aria-label="Round type">
          {STAGES.map(([value, label]) => (
            <Link key={value} href={href({ ...state, stage: value, offset: 0 })} className={value === stage ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={value === stage ? "true" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <nav className="rb-chips" aria-label="Open jobs">
          <Link href={href({ ...state, withJobs: !withJobs, offset: 0 })} className={withJobs ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={withJobs ? "true" : undefined}>With open jobs</Link>
        </nav>
      </div>

      {!found ? (
        <p className="rb-empty">The raises did not load. The site is busy for a moment. <a className="a-link" href={href(state)}>Try again</a></p>
      ) : raises.length === 0 ? (
        <p className="rb-empty">{offset > 0 ? "No more raises." : "No raises match these filters yet."}</p>
      ) : (
        <>
          {hiringNow.length ? (
            <section aria-labelledby="rb-now">
              <h2 className="rb-h2" id="rb-now">Raised and hiring now</h2>
              <RaiseTable raises={hiringNow} label="Raises of companies with open jobs" />
              <h2 className="rb-h2">All raises, newest first</h2>
            </section>
          ) : null}
          <RaiseTable raises={raises} label="Recent raises" />
        </>
      )}

      <div className="rb-pager">
        {found ? <span className="a-mono a-muted">Showing {raises.length ? offset + 1 : 0}–{offset + raises.length}</span> : <span />}
        <div className="rb-pager-buttons">
          {offset > 0 ? <Link className="a-btn a-btn-ghost" href={href({ ...state, offset: Math.max(0, offset - PAGE_SIZE) })}>← Previous</Link> : null}
          {hasMore ? <Link className="a-btn" href={href({ ...state, offset: offset + PAGE_SIZE })}>Next →</Link> : null}
        </div>
      </div>
    </main>
  );
}
