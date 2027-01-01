"use client";

import Link from "@/app/components/SiteLink";
import type { NextRound } from "@/lib/home/next-by-round";
import { useEffect, useState } from "react";
import { NextOpen, NextSentence } from "../home/NextSentence";

const roundName = (round: NextRound) => round.label === "D or later" ? "Series D or later" : round.label;

export function NextTop({ rounds, days }: { rounds: NextRound[]; days: number }) {
  const [picked, setPicked] = useState(() => (rounds.find((round) => round.companies.length) ?? rounds[0])?.key ?? "");
  const [popOpen, setPopOpen] = useState(false);
  const active = rounds.find((round) => round.key === picked)
    ?? rounds.find((round) => round.companies.length)
    ?? rounds[0];
  useEffect(() => {
    if (!popOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setPopOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [popOpen]);
  if (!active) return null;
  const name = roundName(active);
  const shown = active.companies.slice(0, 3);

  return (
    <section className="rb-next" aria-labelledby="rb-next-h">
      <div className="rb-next-head">
        <h2 id="rb-next-h">Just raised. Likely to hire next.</h2>
        <div className="rb-next-tabs" role="group" aria-label="Choose a round">
          {rounds.map((round) => (
            <button key={round.key} type="button" aria-pressed={round.key === active.key}
              disabled={round.companies.length === 0}
              onClick={() => { setPicked(round.key); setPopOpen(false); }}>{round.label}</button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="rb-next-none">No guess yet for a {name} raise in the last {days} days.</p>
      ) : (
        <div className="rb-next-list">
          {shown.map((company) => (
            <div key={company.id} className="rb-next-company">
              <NextSentence company={company} logoSize={30} />
              <NextOpen open={company.open} />
            </div>
          ))}
        </div>
      )}
      <div className="rb-next-foot">
        <span className="nx-guess">
          Our guess
          <button
            type="button"
            className="nx-i"
            aria-expanded={popOpen}
            aria-controls="rb-next-pop"
            aria-label="How we made this guess"
            onClick={() => setPopOpen((open) => !open)}
          >i</button>
        </span>
      </div>
      <div id="rb-next-pop" className="nx-pop rb-next-pop" hidden={!popOpen}>
        {shown.map((company) => (
          <p key={company.id}>
            <b>{company.name}:</b>{" "}
            {company.why ? `${company.why.replace(/\.$/, "")}. ` : ""}
            {company.roles.map((role) => `${role.role} ${role.percent}${role.listedNow ? "" : " (no open job yet)"}`).join(", ")}.
          </p>
        ))}
        <p>These are types of role for the next {days} days, from each company&apos;s own job board. They are not open jobs.{" "}
          <Link href="/how-it-works#next-roles">How we test this</Link></p>
        {active.without > 0 ? (
          <p>
            {active.without} more {active.without === 1 ? "company" : "companies"} raised a {name} round in the last {days} days.
            {" "}No guess yet: we know too little about their job boards.
          </p>
        ) : null}
      </div>
    </section>
  );
}
