import type { ReactNode } from "react";
import { CHECK_TIERS } from "@/lib/refresh-schedule";
import "./diagrams.css";

/** Drawings for /how-it-works. All words are real text, so a screen reader and a search engine can read them. */

export type PathStep = { title: string; text: ReactNode; count?: string };

export function Path({ label, steps }: { label: string; steps: PathStep[] }) {
  return (
    <ol className="hd-path" aria-label={label} style={{ "--steps": steps.length } as React.CSSProperties}>
      {steps.map((step) => (
        <li key={step.title}>
          <strong>{step.title}</strong>
          <span>{step.text}</span>
          {step.count ? <em>{step.count}</em> : null}
        </li>
      ))}
    </ol>
  );
}

type Check = "Listed" | "Missing" | "No answer";
const CHECK_ROWS: Array<{ checks: Check[]; result: string; why: string }> = [
  { checks: ["Listed", "Missing", "Missing"], result: "Closed", why: "Two misses in a row" },
  { checks: ["Listed", "Missing", "Listed"], result: "Stays open", why: "It came back" },
  { checks: ["Listed", "No answer", "Listed"], result: "Stays open", why: "A failed check proves nothing" },
];

/** What three checks in a row say about one job. */
export function CloseRule({ gapHours }: { gapHours: number }) {
  return (
    <table className="hd-close">
      <caption>Three examples for one job. The two misses must be at least {gapHours} hours apart.</caption>
      <thead><tr><th scope="col">Check 1</th><th scope="col">Check 2</th><th scope="col">Check 3</th><th scope="col">We show</th></tr></thead>
      <tbody>
        {CHECK_ROWS.map((row) => (
          <tr key={row.why}>
            {row.checks.map((check, index) => <td key={index}><span data-check={check}>{check}</span></td>)}
            <td><strong>{row.result}</strong><small>{row.why}</small></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const DAYS = 3;
const TIER_ROWS: Array<[string, number]> = [
  ["New, funded or just changed", CHECK_TIERS.hot],
  ["Changed this month", CHECK_TIERS.normal],
  ["Quiet", CHECK_TIERS.quiet],
  ["No change for a long time", CHECK_TIERS.dormant],
];

/** The checks of four boards in the same three days. */
export function CheckRhythm() {
  const hours = DAYS * 24;
  return (
    <figure className="hd-rhythm">
      <figcaption>Checks of one board in {DAYS} days</figcaption>
      {TIER_ROWS.map(([label, every]) => {
        const count = Math.floor(hours / every);
        return (
          <div key={label}>
            <span>{label}</span>
            <i aria-hidden="true">{Array.from({ length: count }, (_, index) => <b key={index} style={{ left: `${((index + 1) * every / hours) * 100}%` }} />)}</i>
            <span>{count} {count === 1 ? "check" : "checks"}</span>
          </div>
        );
      })}
      <div className="hd-axis" aria-hidden="true"><span /><i>{Array.from({ length: DAYS }, (_, day) => <small key={day}>Day {day + 1}</small>)}</i><span /></div>
    </figure>
  );
}

/** The parts of a score of 100 points. */
export function ScoreParts({ name, parts }: { name: string; parts: Array<[string, number]> }) {
  return (
    <div className="hd-score">
      <p>{name}</p>
      <ul style={{ gridTemplateColumns: parts.map(([, points]) => `${points}fr`).join(" ") }}>
        {parts.map(([label, points]) => <li key={label}><b>{points}</b><span>{label}</span></li>)}
      </ul>
    </div>
  );
}
