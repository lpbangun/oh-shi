"use client";

import { useState } from "react";

type Group = "eng" | "gtm" | "product" | "other";
export type WeeklyWeek = { label: string; start?: string; total: number; groups: Record<Group, number> };
export type WeeklyFamily = { family: string; count: number; group: Group };

const ORDER: Group[] = ["eng", "gtm", "product", "other"];
const LABELS: Record<Group, string> = { eng: "Engineering", gtm: "GTM", product: "Product and data", other: "Everything else" };
const n = (v: number) => v.toLocaleString("en-US");

export function OverviewWeekly({ weeks, families, total, since }: {
  weeks: WeeklyWeek[]; families: WeeklyFamily[]; total: number; since: string;
}) {
  const [mode, setMode] = useState<"week" | "family">("week");
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...weeks.map((w) => w.total));
  const famMax = Math.max(1, ...families.map((f) => f.count));
  const last = weeks.length - 1;

  return (
    <div className="a-dark ov-weekly">
      <div className="ov-weekly-head">
        <h2 className="a-h3 ov-card-title">Roles by week first listed</h2>
        <div className="ov-toggle" role="group" aria-label="Chart view">
          <button type="button" aria-pressed={mode === "week"} onClick={() => setMode("week")}>Week</button>
          <button type="button" aria-pressed={mode === "family"} onClick={() => setMode("family")}>Role family</button>
        </div>
      </div>
      <div className="ov-weekly-big">
        <span className="a-num ov-weekly-num">{n(total)}</span>
        <span className="ov-weekly-cap">open roles listed since {since}</span>
      </div>

      {mode === "week" ? (
        <>
          <div className="ov-chart" onMouseLeave={() => setHover(null)}>
            {weeks.map((w, i) => {
              const tipLeft = i > last / 2;
              return (
                <div key={w.label} className={`ov-col${hover === i ? " is-hot" : ""}${hover !== null && hover !== i ? " is-dim" : ""}`}
                  tabIndex={0} role="img" aria-label={`${w.label}: ${n(w.total)} roles`}
                  onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}>
                  <div className="ov-stack" style={{ height: `${(w.total / max) * 100}%` }}>
                    {ORDER.map((g) => w.groups[g] > 0 ? (
                      <span key={g} className={`ov-seg ov-seg-${g}`} style={{ flexGrow: w.groups[g] }} />
                    ) : null)}
                  </div>
                  {hover === i ? (
                    <div className={`ov-tip ${tipLeft ? "ov-tip-l" : "ov-tip-r"}`}>
                      <div className="ov-tip-head"><span className="a-mono">{w.label}</span><span className="a-mono">{n(w.total)}</span></div>
                      {ORDER.map((g) => (
                        <div key={g} className="ov-tip-row">
                          <span className={`ov-dot ov-seg-${g}`} /><span>{LABELS[g]}</span><span className="a-mono">{n(w.groups[g])}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          <div className="ov-axis a-mono"><span>{shortDate(weeks[0]?.start)}</span><span>{shortDate(weeks[last]?.start)}</span></div>
        </>
      ) : (
        <div className="ov-famlist">
          {families.map((f) => (
            <div key={f.family} className="ov-famrow">
              <span>{f.family}</span>
              <span className="ov-famtrack"><span className={`ov-fambar ov-seg-${f.group}`} style={{ width: `${(f.count / famMax) * 100}%` }} /></span>
              <span className="a-mono">{n(f.count)}</span>
            </div>
          ))}
        </div>
      )}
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
