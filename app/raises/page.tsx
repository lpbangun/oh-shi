import { pageMeta } from "@/lib/page-meta";
import Link from "@/app/components/SiteLink";
import { env } from "cloudflare:workers";
import {
  PAGE_SIZE, formatAmount, listRaisesView, roundLabel, sourceLabel,
  type RaiseView,
} from "@/lib/raises-view";
import { LAST_STOP, parseRoundRange, roundRangeParams, type RoundRange } from "@/lib/raise-rounds";
import { lastGood } from "@/lib/home/last-good";
import { HeroLogo } from "../home/HeroLogo";
import "../home/raises.css";

export const dynamic = "force-dynamic";

export const metadata = pageMeta({
  title: "Recent raises",
  description: "US and Canada startup funding rounds from the last 30 days, with receipts and the hiring status of each company.",
  path: "/raises",
});

const DAY_OPTIONS = [7, 30, 90];
const STAGES: Array<[RoundRange | null, string]> = [
  [null, "All rounds"],
  [{ from: 1, to: 2 }, "Early (Seed and Series A)"],
  [{ from: 3, to: LAST_STOP }, "Late (B and later)"],
];
const sameRange = (a: RoundRange | null, b: RoundRange | null) =>
  a === b || (a !== null && b !== null && a.from === b.from && a.to === b.to);

/** First page of each time window, round range and named filter; up to 5 minutes old. Searches and later pages are always read. */
const firstPages = new Map<string, () => Promise<Awaited<ReturnType<typeof listRaisesView>>>>();
function firstPageFor(days: number, rounds: RoundRange | null, named: boolean) {
  const key = `${days} ${rounds ? `${rounds.from}-${rounds.to}` : "all"} ${named}`;
  let load = firstPages.get(key);
  if (!load) {
    load = lastGood(() => listRaisesView(env.DB, { days, rounds, named, q: "", offset: 0 }), 5 * 60_000);
    firstPages.set(key, load);
  }
  return load;
}

type Params = { days?: string; stage?: string; round_from?: string; round_to?: string; named?: string; jobs?: string; quiet?: string; q?: string; offset?: string };

function href(state: { days: number; rounds: RoundRange | null; named: boolean; q: string; offset: number; withJobs: boolean; quiet: boolean }) {
  const params = new URLSearchParams();
  const range = roundRangeParams(state.rounds);
  if (state.days !== 30) params.set("days", String(state.days));
  if (range.round_from) params.set("round_from", range.round_from);
  if (range.round_to) params.set("round_to", range.round_to);
  if (state.named) params.set("named", "1");
  if (state.quiet) params.set("quiet", "1");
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
  const body = <>
    <HeroLogo domain={raise.companyDomain || ""} name={raise.companyName} size={40} />
    <span><b>{raise.companyName}</b>{raise.companyDomain ? <span className="rb-sub">{raise.companyDomain}</span> : null}</span>
  </>;
  // Every company opens something: its page here, else its own site, else the source of the raise.
  return (
    <div role="cell">
      {raise.companySlug ? <Link className="rb-cell-co" href={`/company/${raise.companySlug}`}>{body}</Link>
        : <a className="rb-cell-co" href={raise.companyDomain ? `https://${raise.companyDomain}` : raise.receiptUrl} target="_blank" rel="noreferrer">{body}</a>}
    </div>
  );
}

/** The newest jobs of the company. Without open jobs the row states the one fact that we have: the raise. */
function OpenJobs({ raise }: { raise: RaiseView }) {
  const { count, newest } = raise.jobs;
  if (count && raise.companySlug) return (
    <div role="cell" className="rb-hiring rb-jobs">
      <ul>{newest.map((job) => <li key={job.id}><Link href={`/job/${job.id}`}>{job.title}</Link></li>)}</ul>
      <Link className="rb-jobs-all" href={`/company/${raise.companySlug}`}>{count === 1 ? "See the open job" : `See all ${count} open jobs`} <span aria-hidden="true">→</span></Link>
    </div>
  );
  return (
    <div role="cell" className="rb-hiring">Raised</div>
  );
}

/** Types of role, never job titles. A percentage only where the forecast is about this company. */
function LikelyNext({ raise }: { raise: RaiseView }) {
  const { likely } = raise;
  if (!likely) return <div role="cell" className="rb-likely" />;
  return (
    <div role="cell" className="rb-likely">
      <span className="rb-likely-head">{likely.kind === "forecast" ? "Likely in 30 days"
        : `Common after a ${roundLabel(likely.roundType)}${likely.estimated ? "-size" : ""} raise`}</span>
      {likely.kind === "forecast" ? (
        <ul>{likely.roles.map((item) => (
          <li key={item.role}><b>{item.role}</b> {item.percent}{item.listedNow ? null : <span className="rb-likely-new"> · no open job yet</span>}</li>
        ))}</ul>
      ) : <p>{likely.roles.join(", ")}</p>}
    </div>
  );
}

function RaiseTable({ raises, label }: { raises: RaiseView[]; label: string }) {
  return (
    <div className="rb-table" role="table" aria-label={label}>
      <div className="rb-thead" role="row">
        <span role="columnheader">Company</span><span role="columnheader">Round</span><span role="columnheader">Amount</span>
        <span role="columnheader">Announced</span><span role="columnheader">Source</span><span role="columnheader">Open jobs</span><span role="columnheader">Likely next roles</span>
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
            {raise.quiet ? <span className="a-pill rb-quiet" title="We know this raise only from an SEC filing. We found no news story.">Quiet raise</span> : null}
            {raise.confirmed ? <span className="a-pill rb-confirmed" title="Confirmed by a second source">confirmed</span> : null}
          </div>
          <OpenJobs raise={raise} />
          <LikelyNext raise={raise} />
        </div>
      ))}
    </div>
  );
}

export default async function RaisesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const requestedDays = Number(params.days);
  const days = DAY_OPTIONS.includes(requestedDays) ? requestedDays : 30;
  const rounds = parseRoundRange({ round_from: params.round_from, round_to: params.round_to, stage: params.stage });
  const named = params.named === "1";
  const q = (params.q || "").trim().slice(0, 80);
  const offset = Math.min(100_000, Math.max(0, Math.floor(Number(params.offset)) || 0));

  const withJobs = params.jobs === "1";
  const quiet = params.quiet === "1";
  const state = { days, rounds, named, q, offset, withJobs, quiet };
  const range = roundRangeParams(rounds);
  const firstPage = !q && !withJobs && !quiet && offset === 0 ? firstPageFor(days, rounds, named) : undefined;
  const found = await (firstPage ? firstPage() : listRaisesView(env.DB, state)).catch((error) => {
    console.error("Raises could not load.", error);
    return null;
  });
  const { raises, hasMore } = found ?? { raises: [], hasMore: false };
  // The first page starts with the companies that a job seeker can apply to today.
  const hiringNow = firstPage && found?.withJobs
    ? await listRaisesView(env.DB, { ...state, withJobs: true, limit: 6 }).then((page) => page.raises, () => [])
    : [];
  const jobsNote = found && !withJobs && !quiet ? `${found.withJobs} of these ${found.total} raises have open jobs here.` : null;

  return (
    <main className="a-wrap rb-page">
      <header className="ph ph-raises">
      <Link href="/" className="rb-back">&larr; Back to open jobs</Link>
      <h1 className="a-h1">Who raised recently</h1>
      <p className="a-lede">
        US and Canada funding rounds, newest first. Each row links to its source, and to the open jobs that we
        found on the company&rsquo;s own careers page. {jobsNote} Also available as <Link href="/api/v1/raises">JSON</Link>.
      </p>
      </header>

      <div className="rb-controls">
        <form action="/raises" method="get" className="rb-search" role="search" aria-label="Filter raises">
          <input type="hidden" name="days" value={days} />
          {range.round_from ? <input type="hidden" name="round_from" value={range.round_from} /> : null}
          {range.round_to ? <input type="hidden" name="round_to" value={range.round_to} /> : null}
          {named ? <input type="hidden" name="named" value="1" /> : null}
          {withJobs ? <input type="hidden" name="jobs" value="1" /> : null}
          {quiet ? <input type="hidden" name="quiet" value="1" /> : null}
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
          {STAGES.map(([value, label]) => {
            const active = sameRange(value, rounds);
            return (
              <Link key={label} href={href({ ...state, rounds: value, offset: 0 })} className={active ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={active ? "true" : undefined}>
                {label}
              </Link>
            );
          })}
        </nav>
        <nav className="rb-chips" aria-label="Open jobs">
          <Link href={href({ ...state, withJobs: !withJobs, offset: 0 })} className={withJobs ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={withJobs ? "true" : undefined}>With open jobs</Link>
          <Link href={href({ ...state, quiet: !quiet, offset: 0 })} className={quiet ? "a-chip rb-chip is-active" : "a-chip rb-chip"} aria-current={quiet ? "true" : undefined}>Quiet raises</Link>
        </nav>
      </div>

      {quiet ? (
        <p className="rb-note"><b>Quiet raise:</b> the company told the SEC about new money and has open jobs, but we found no news story. A story can still exist. In a check of 20, 6 had one that we missed.</p>
      ) : null}
      <p className="rb-note"><b>Likely next roles</b> are estimates for the next 30 days, not open jobs. A percentage is about that company. &ldquo;Common after&rdquo; is about other startups. <Link href="/how-it-works#next-roles">How we test this</Link></p>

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
