import Link from "next/link";
import "./longopen.css";
import { getHowItWorksData } from "@/lib/home/how-it-works";
import { getLongOpenData, pct, shortDate } from "@/lib/home/long-open";

const nf = new Intl.NumberFormat("en-US");

const STEPS = [
  "Reads the role from the company’s page",
  "Records the day it first appeared",
  "Sorts it into one of seven role families",
  "Checks again on a schedule, and drops it when it closes",
];

function etClock(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return null;
  const opts = { timeZone: "America/New_York" } as const;
  const day = date.toLocaleDateString("en-US", opts);
  return {
    today: day === new Date().toLocaleDateString("en-US", opts),
    time: date.toLocaleTimeString("en-US", { ...opts, hour: "numeric", minute: "2-digit" }),
    date: shortDate(iso, false),
  };
}

function Lines({ side, ys, mid }: { side: "in" | "out"; ys: number[]; mid: number }) {
  const w = 64;
  const h = 335;
  return (
    <svg className={`hw-lines hw-lines-${side}`} width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      {ys.map((y) => {
        const from = side === "in" ? { x: 0, y } : { x: 0, y: mid };
        const to = side === "in" ? { x: w, y: mid } : { x: w, y };
        const c = w / 2;
        return (
          <path key={y} d={`M${from.x} ${from.y} C${from.x + c} ${from.y} ${to.x - c} ${to.y} ${to.x} ${to.y}`} fill="none" stroke="#b9b8ad" strokeWidth="1.2" />
        );
      })}
      {side === "in" ? (
        <>
          {ys.map((y) => <circle key={y} cx="3" cy={y} r="3.5" fill="var(--ink)" />)}
          <circle cx={w - 3} cy={mid} r="3.5" fill="var(--ink)" />
        </>
      ) : (
        <>
          <circle cx="3" cy={mid} r="3.5" fill="var(--ink)" />
          {ys.map((y) => <circle key={y} cx={w - 3} cy={y} r="3.5" fill="var(--ink)" />)}
        </>
      )}
    </svg>
  );
}

export async function HowItWorksSection() {
  const [data, lo] = await Promise.all([getHowItWorksData().catch(() => null), getLongOpenData().catch(() => null)]);
  if (!data) return null;
  const ex = data.example;
  const checked = ex?.checkedAt ? etClock(ex.checkedAt) : null;
  const share90 = lo ? pct(lo.over90, lo.total) : "n/a";
  return (
    <section id="how-it-works" className="a-section hw-section" aria-labelledby="hw-title">
      <div className="a-wrap">
        <div className="a-tint hw-panel">
          <h2 className="a-h2 hw-title" id="hw-title">How a role gets from a careers page to this list</h2>
          <p className="a-lede hw-lede">
            {nf.format(data.domains)} startup domains tracked. {nf.format(data.boards)} have a careers page we can read. {nf.format(data.companies)} have roles open today.
          </p>

          <div className="hw-diagram">
            <div className="hw-col hw-in">
              <div className="hw-card hw-c1"><div><h3>Funded startups</h3><p>Domains found in startup directories and funding news</p></div><span className="a-num">{nf.format(data.domains)}</span></div>
              <div className="hw-card hw-c1"><div><h3>Their own careers pages</h3><p>Pages we can read directly, with no job board in between</p></div><span className="a-num">{nf.format(data.boards)}</span></div>
              <div className="hw-card hw-c1"><div><h3>New since yesterday</h3><p>Roles added in the last 24 hours</p></div><span className="a-num">{nf.format(data.addedLast24h)}</span></div>
            </div>
            <Lines side="in" ys={[50, 167, 285]} mid={167} />
            <div className="hw-centre a-dark">
              <div className="hw-brand">OH SHI</div>
              <p>Reads, dates and sorts every posting</p>
              <ol>
                {STEPS.map((step, index) => (
                  <li key={step}><span className="a-mono">{String(index + 1).padStart(2, "0")}</span>{step}</li>
                ))}
              </ol>
            </div>
            <Lines side="out" ys={[80, 255]} mid={167} />
            <div className="hw-col hw-out">
              <div className="hw-card hw-c2"><div><h3>Roles you can search</h3><p>Open today at {nf.format(data.companies)} companies, each linked to its posting</p></div><span className="a-num">{nf.format(data.openRoles)}</span></div>
              <div className="hw-card hw-c3"><div><h3>Hiring statistics</h3><p>Who is hiring, who raised, and how long roles stay open</p></div><span className="a-num">{share90}</span></div>
            </div>
          </div>

          {ex ? (
            <ol className="hw-example">
              <li>
                <span className="a-mono hw-n">01</span>
                <div className="hw-body">
                  <h3>We find the company</h3>
                  <p>
                    {ex.fromRaise
                      ? `${ex.domain} turns up in ${ex.source} and its ${ex.amount ? `${ex.amount} ` : ""}${ex.round} announcement.`
                      : `${ex.domain} is one of the startup domains we track, and it has a careers page we can read.`}
                  </p>
                </div>
                {ex.announced ? <span className="a-pill">{shortDate(ex.announced, false)}</span> : null}
              </li>
              <li>
                <span className="a-mono hw-n">02</span>
                <div className="hw-body">
                  <h3>We read its own careers page</h3>
                  <p>{ex.boardLabel} answers with {nf.format(ex.openRoles)} open roles. Nothing is copied from a job board.</p>
                </div>
                <span className="a-pill">{nf.format(ex.openRoles)} roles</span>
              </li>
              <li>
                <span className="a-mono hw-n">03</span>
                <div className="hw-body">
                  <h3>We keep checking</h3>
                  <p>
                    {ex.roleTitle && ex.roleFirstListed
                      ? `${ex.roleTitle} was first listed on ${shortDate(ex.roleFirstListed, false)} and was still open at ${checked ? `${checked.time} ET ${checked.today ? "today" : `on ${checked.date}`}` : "our last check"}.`
                      : "Each board is read again on its own schedule, and a role is dropped when it closes."}
                  </p>
                </div>
                <span className="a-pill a-pill-dark">Open</span>
              </li>
            </ol>
          ) : null}
          <p className="hw-more"><Link href="/how-it-works" className="a-link">How we source, count and check, and what is missing</Link></p>
        </div>
      </div>
    </section>
  );
}
