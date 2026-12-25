"use client";

import { useState } from "react";

type Group = "eng" | "gtm" | "product" | "other";
export type Bucket = { label: string; start: string; total: number; groups: Record<Group, number> };
export type WeeklyFamily = { family: string; count: number; group: Group };

const ORDER: Group[] = ["eng", "gtm", "product", "other"];
const LABELS: Record<Group, string> = { eng: "Engineering", gtm: "GTM", product: "Product and data", other: "Everything else" };
const MODES = [["day", "Day"], ["week", "Week"], ["family", "Role family"]] as const;
const n = (v: number) => v.toLocaleString("en-US");
const roles = (v: number) => `${n(v)} ${v === 1 ? "role" : "roles"}`;

function Total({ value, note }: { value: number; note: string }) {
  return <div className="ov-weekly-big"><span className="a-num ov-weekly-num">{n(value)}</span><span className="ov-weekly-cap">{note}</span></div>;
}

/** Point at a bar, or move to it with the keyboard, to read its date and its numbers. The styles do the showing. */
function Bars({ bars, name, note, hidden }: { bars: Bucket[]; name: string; note: string; hidden: boolean }) {
  const max = Math.max(1, ...bars.map((b) => b.total));
  return (
    <div className="ov-pane" data-mode={name} hidden={hidden}>
      <Total value={bars.reduce((sum, bar) => sum + bar.total, 0)} note={note} />
      <div className="ov-chart">
        {bars.map((bar, i) => (
          <div key={bar.start} className="ov-col" tabIndex={0} role="img" aria-label={`${bar.label}: ${roles(bar.total)}. ${ORDER.map((g) => `${LABELS[g]} ${n(bar.groups[g])}`).join(", ")}`}>
            <div className="ov-stack" style={{ height: `${(bar.total / max) * 100}%` }}>
              {ORDER.map((g) => bar.groups[g] > 0 ? <span key={g} className={`ov-seg ov-seg-${g}`} style={{ flexGrow: bar.groups[g] }} /> : null)}
            </div>
            <div className={`ov-tip ${i > bars.length / 2 ? "ov-tip-l" : "ov-tip-r"}`} aria-hidden="true">
              <p className="ov-tip-date">{bar.label}</p>
              <p className="ov-tip-total">{roles(bar.total)}</p>
              {ORDER.map((g) => (
                <div key={g} className="ov-tip-row"><span className={`ov-dot ov-seg-${g}`} /><span>{LABELS[g]}</span><b>{n(bar.groups[g])}</b></div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="ov-axis"><span>{shortDate(bars[0]?.start)}</span><span>{shortDate(bars[Math.floor(bars.length / 2)]?.start)}</span><span>{shortDate(bars.at(-1)?.start)}</span></div>
    </div>
  );
}

export function OverviewWeekly({ days, weeks, families, open, since }: {
  days: Bucket[]; weeks: Bucket[]; families: WeeklyFamily[]; open: number; since: string;
}) {
  const [mode, setMode] = useState<"day" | "week" | "family">("week");
  const famMax = Math.max(1, ...families.map((f) => f.count));
  return (
    <div className="a-dark ov-weekly">
      <div className="ov-weekly-head">
        <h2 className="a-h3 ov-card-title">Roles by the date they were listed</h2>
        <div className="ov-toggle" role="group" aria-label="Chart view">
          {MODES.map(([key, label]) => <button type="button" key={key} data-mode={key} aria-pressed={mode === key} onClick={() => setMode(key)}>{label}</button>)}
        </div>
      </div>
      <Bars bars={days} name="day" note={`open roles listed in the last ${days.length} days`} hidden={mode !== "day"} />
      <Bars bars={weeks} name="week" note={`open roles listed since ${since}`} hidden={mode !== "week"} />
      <div className="ov-pane ov-famlist" data-mode="family" hidden={mode !== "family"}>
        <Total value={open} note="open roles in all" />
        {families.map((f) => (
          <div key={f.family} className="ov-famrow">
            <span>{f.family}</span>
            <span className="ov-famtrack"><span className={`ov-fambar ov-seg-${f.group}`} style={{ width: `${(f.count / famMax) * 100}%` }} /></span>
            <span className="a-mono">{n(f.count)}</span>
          </div>
        ))}
      </div>
      <div className="ov-legend">
        {ORDER.map((g) => <span key={g}><i className={`ov-dot ov-seg-${g}`} />{LABELS[g]}</span>)}
      </div>
    </div>
  );
}

function shortDate(iso?: string) {
  if (!iso) return "";
  return new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}
