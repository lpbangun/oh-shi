"use client";

import { useState } from "react";
import Link from "@/app/components/SiteLink";
import { dayMonth } from "@/lib/home/day-month";
import type { NextRound } from "@/lib/home/next-by-round";
import { formatAmount } from "@/lib/money";
import { HeroLogo } from "../home/HeroLogo";

const roundName = (round: NextRound) => round.label === "D or later" ? "Series D or later" : round.label;

function companyMeta(company: NextRound["companies"][number]) {
  return [
    company.roundInferred ? `${company.roundLabel} est.` : null,
    company.amountUsd ? formatAmount(company.amountUsd) : null,
    dayMonth(company.announcedOn),
  ].filter(Boolean).join(", ");
}

export function NextTop({ rounds, days }: { rounds: NextRound[]; days: number }) {
  const [picked, setPicked] = useState(() => (rounds.find((round) => round.companies.length) ?? rounds[0])?.key ?? "");
  const active = rounds.find((round) => round.key === picked)
    ?? rounds.find((round) => round.companies.length)
    ?? rounds[0];
  if (!active) return null;
  const name = roundName(active);

  return (
    <section className="rb-next" aria-labelledby="rb-next-h">
      <h2 id="rb-next-h">Just raised. Likely to hire next.</h2>
      <p className="rb-next-note">
        Guesses for the next 30 days, from each company&rsquo;s own job board. Types of role, not open jobs.{" "}
        <Link href="/how-it-works#next-roles">How we test this</Link>
      </p>
      <div className="rb-next-tabs" role="group" aria-label="Choose a round">
        {rounds.map((round) => (
          <button key={round.key} type="button" aria-pressed={round.key === active.key}
            onClick={() => setPicked(round.key)}>{round.label}</button>
        ))}
      </div>
      {active.companies.length === 0 ? (
        <p className="rb-next-none">No guess yet for a {name} raise in the last {days} days.</p>
      ) : (
        <>
          <ul className="rb-next-cards">
            {active.companies.slice(0, 3).map((company) => {
              const body = <>
                <HeroLogo domain={company.domain || ""} name={company.name} size={30} />
                <b>{company.name}</b>
                <span>{companyMeta(company)}</span>
              </>;
              return (
                <li key={company.id}>
                  {company.slug
                    ? <Link className="rb-next-co" href={`/company/${company.slug}`}>{body}</Link>
                    : <div className="rb-next-co">{body}</div>}
                  {company.sector !== null ? <p className="rb-next-sector">{company.sector}</p> : null}
                  <ul className="rb-next-roles">
                    {company.roles.map((item) => (
                      <li key={item.role}>
                        <b>{item.role}</b>
                        <span>{item.percent}</span>
                        {item.listedNow ? null : <em>no open job yet</em>}
                      </li>
                    ))}
                  </ul>
                  {company.why !== null ? <p className="rb-next-why"><b>Why:</b> {company.why}</p> : null}
                </li>
              );
            })}
          </ul>
          {active.without > 0 ? (
            <p className="rb-next-none">
              {active.without} more {active.without === 1 ? "company" : "companies"} raised a {name} round in the last {days} days.
              {" "}No guess yet: we know too little about their job boards.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
