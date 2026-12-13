import type { Metadata } from "next";
import Link from "next/link";
import { env } from "cloudflare:workers";
import {
  PAGE_SIZE, formatAmount, hiringStatusText, listRaisesView, roundLabel, sourceLabel,
  type RaiseStage, type RaiseView,
} from "@/lib/raises-view";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Recent raises — OH SHI",
  description: "US and Canada startup funding rounds from the last 30 days, with receipts and the hiring status of each company.",
};

const DAY_OPTIONS = [7, 30, 90];
const STAGES: Array<[RaiseStage, string]> = [["all", "All rounds"], ["early", "Early (pre-seed, seed, A)"], ["late", "Late (B and later)"]];

type Params = { days?: string; stage?: string; q?: string; offset?: string };

function href(state: { days: number; stage: RaiseStage; q: string; offset: number }) {
  const params = new URLSearchParams();
  if (state.days !== 30) params.set("days", String(state.days));
  if (state.stage !== "all") params.set("stage", state.stage);
  if (state.q) params.set("q", state.q);
  if (state.offset > 0) params.set("offset", String(state.offset));
  const query = params.toString();
  return query ? `/raises?${query}` : "/raises";
}

function CompanyCell({ raise }: { raise: RaiseView }) {
  const label = raise.companySlug ? <Link href={`/company/${raise.companySlug}`}>{raise.companyName}</Link> : <>{raise.companyName}</>;
  return (
    <td data-label="Company">
      <strong>{label}</strong>
      {raise.companyDomain ? <div className="raise-sub">{raise.companyDomain}</div> : null}
    </td>
  );
}

export default async function RaisesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const requestedDays = Number(params.days);
  const days = DAY_OPTIONS.includes(requestedDays) ? requestedDays : 30;
  const stage: RaiseStage = params.stage === "early" || params.stage === "late" ? params.stage : "all";
  const q = (params.q || "").trim().slice(0, 80);
  const offset = Math.max(0, Math.floor(Number(params.offset)) || 0);

  const { raises, hasMore } = await listRaisesView(env.DB, { days, stage, q, offset });
  const state = { days, stage, q, offset };

  return (
    <main className="detail-page">
      <Link href="/" className="back-link">Back to open jobs</Link>
      <section className="truth-note" style={{ marginTop: 30 }}>
        <span className="eyebrow">Raise radar</span>
        <h1 style={{ fontSize: "clamp(26px, 3.4vw, 40px)", margin: "10px 0 12px" }}>Who raised, and are they hiring yet?</h1>
        <p>
          US and Canada funding rounds, newest first. Each row links to its source. Hiring status comes from
          our Expected tracker, which estimates a posting window from past rounds and is not a prediction of any
          single company. Also available as <Link href="/api/v1/raises">JSON</Link>.
        </p>
      </section>

      <form action="/raises" method="get" className="raise-filters" role="search" aria-label="Filter raises">
        <input type="hidden" name="days" value={days} />
        {stage !== "all" ? <input type="hidden" name="stage" value={stage} /> : null}
        <div className="search-box">
          <input name="q" defaultValue={q} placeholder="Search by company or domain" aria-label="Search raises by company" />
          <button type="submit" className="secondary-cta" style={{ margin: 8 }}>Search</button>
        </div>
      </form>
      <nav className="raise-filter-row" aria-label="Time window">
        {DAY_OPTIONS.map((value) => (
          <Link key={value} href={href({ ...state, days: value, offset: 0 })} className={value === days ? "raise-chip active" : "raise-chip"} aria-current={value === days ? "true" : undefined}>
            Last {value} days
          </Link>
        ))}
      </nav>
      <nav className="raise-filter-row" aria-label="Round type">
        {STAGES.map(([value, label]) => (
          <Link key={value} href={href({ ...state, stage: value, offset: 0 })} className={value === stage ? "raise-chip active" : "raise-chip"} aria-current={value === stage ? "true" : undefined}>
            {label}
          </Link>
        ))}
      </nav>

      {raises.length === 0 ? (
        <p className="empty-state">{offset > 0 ? "No more raises." : "No raises match these filters yet."}</p>
      ) : (
        <div className="raises-wrap">
          <table className="raises-table">
            <thead>
              <tr><th>Company</th><th>Round</th><th>Amount</th><th>Announced</th><th>Source</th><th>Hiring status</th></tr>
            </thead>
            <tbody>
              {raises.map((raise) => (
                <tr key={raise.id}>
                  <CompanyCell raise={raise} />
                  <td data-label="Round">
                    {roundLabel(raise.roundType)}
                    {raise.roundInferred ? <span className="raise-sub" title="Round estimated from the amount"> est.</span> : null}
                  </td>
                  <td data-label="Amount">{formatAmount(raise.amountUsd)}</td>
                  <td data-label="Announced"><time dateTime={raise.announcedOn}>{raise.announcedOn}</time></td>
                  <td data-label="Source">
                    <a href={raise.receiptUrl} target="_blank" rel="noreferrer">{sourceLabel(raise.sourceKind)}</a>
                    {raise.confirmed ? <span className="verified-pill raise-confirmed" title="Confirmed by a second source">confirmed</span> : null}
                  </td>
                  <td data-label="Hiring status">{hiringStatusText(raise.hiring)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="pager">
        <span className="pager-status">Showing {raises.length ? offset + 1 : 0}–{offset + raises.length}</span>
        <div className="pager-buttons">
          {offset > 0 ? <Link className="secondary-cta" href={href({ ...state, offset: Math.max(0, offset - PAGE_SIZE) })}>← Previous</Link> : null}
          {hasMore ? <Link className="primary-cta" href={href({ ...state, offset: offset + PAGE_SIZE })}>Next →</Link> : null}
        </div>
      </div>
    </main>
  );
}
