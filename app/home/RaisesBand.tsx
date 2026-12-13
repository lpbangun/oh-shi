import Link from "next/link";
import { env } from "cloudflare:workers";
import { getRaisesBand } from "@/lib/home/raises-band";
import { formatAmount } from "@/lib/raises-view";
import { RaisesAccordion, type RaiseItem } from "./RaisesAccordion";
import "./raises.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];

const parts = (iso: string) => {
  const [, m, d] = iso.split("-").map(Number);
  return { m: m - 1, d };
};
export const shortDate = (iso: string) => { const p = parts(iso); return `${p.d} ${MONTHS[p.m]}`; };
export const longDate = (iso: string) => { const p = parts(iso); return `${p.d} ${FULL_MONTHS[p.m]}`; };
const word = (n: number) => (n < WORDS.length ? WORDS[n] : n.toLocaleString("en-US"));
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export async function RaisesBandSection() {
  const band = await getRaisesBand(env.DB);

  if (!band) {
    return (
      <section className="a-band-dark rb-band rb-band-empty" id="raises" aria-labelledby="rb-heading">
        <div className="a-wrap">
          <h2 className="a-h2" id="rb-heading">Raise radar</h2>
          <p className="a-lede">No dated US or Canada raises in the last 90 days yet. New rounds appear here as they are announced.</p>
          <Link className="a-btn a-btn-light rb-empty-cta" href="/raises">See every raise</Link>
        </div>
      </section>
    );
  }

  const items: RaiseItem[] = band.raises.map((r) => ({
    id: r.id,
    name: r.name,
    domain: r.domain,
    round: r.roundLabel,
    amount: formatAmount(r.amountUsd),
    date: shortDate(r.announcedOn),
    longDate: longDate(r.announcedOn),
    iso: r.announcedOn,
    roles: r.openRoles,
    href: r.slug ? `/company/${r.slug}` : `/postings?q=${encodeURIComponent(r.name)}`,
  }));

  const monthLabel = longDate(band.monthStart);
  const { top, coverage } = band;
  const thin = band.raises.length < 5;
  const window = band.windowDays;

  return (
    <section className="a-band-dark rb-band" id="raises" aria-labelledby="rb-heading">
      <div className="a-wrap">
        <h2 className="a-h2 rb-title" id="rb-heading">
          {cap(word(band.quarterCount))} dated {plural(band.quarterCount, "raise", "raises")} this quarter, {word(band.monthCount)} since {monthLabel}
        </h2>
        <p className="a-lede">
          Fresh funding is the clearest sign a startup is about to hire. Each round is listed next to the roles that company has open today. Open a row for the detail.
        </p>

        <div className="rb-card">
          <div className="rb-strip">
            <div className="rb-cell rb-cell-main">
              <div className="a-num rb-big">{formatAmount(band.totalUsd || null)} in new funding</div>
              <p className="rb-cell-note a-mono">Last {window} days · {band.raises.length < band.companyCount ? `latest 10 of ${band.companyCount} companies shown below` : `${band.companyCount} ${plural(band.companyCount, "company", "companies")}`}</p>
            </div>
            <div className="rb-cell">
              <div className="rb-mid">
                {band.rolesTotal.toLocaleString("en-US")} {plural(band.rolesTotal, "role", "roles")} open at {band.rolesCompanies === band.companyCount ? "those" : "the"} {word(band.rolesCompanies)} {plural(band.rolesCompanies, "company", "companies")}{band.rolesCompanies === band.companyCount ? "" : " with a board"}
              </div>
              {band.breakdown.length ? (
                <p className="rb-cell-note a-mono">{band.breakdown.map((b) => `${b.name} ${b.roles}`).join(" · ")}</p>
              ) : <p className="rb-cell-note a-mono">None of these companies has a tracked board yet.</p>}
            </div>
            <div className="rb-cell">
              {top ? (
                <>
                  <div className="rb-mid">{formatAmount(top.amountUsd)} of it went to {top.name}</div>
                  <p className="rb-cell-note a-mono">{top.roundLabel}, announced {shortDate(top.announcedOn)}</p>
                </>
              ) : <div className="rb-mid">No round sizes disclosed in this window.</div>}
            </div>
          </div>
          <RaisesAccordion items={items} />
        </div>

        <div className="rb-foot">
          <p className="rb-foot-note">
            Round sizes and dates come from each company&apos;s announcement or SEC filing. OH SHI has a dated round for only {coverage.withRaise.toLocaleString("en-US")} of the {coverage.tracked.toLocaleString("en-US")} companies it tracks, so this list is {thin ? "thin and " : ""}incomplete.
          </p>
          <Link className="a-btn a-btn-light" href="/raises">See every raise</Link>
        </div>
      </div>
    </section>
  );
}
