"use client";

import Link from "@/app/components/SiteLink";
import { dayMonth } from "@/lib/home/day-month";
import type { NextRound } from "@/lib/home/next-by-round";
import { formatAmount } from "@/lib/money";
import { useEffect, useRef, useState } from "react";
import { HeroLogo } from "./HeroLogo";

const EVERY = 7000;

/**
 * One likely next role list for a raised round at a time. It shows the next round
 * with a company every 7 seconds, waits while a person points at it, uses the
 * keyboard in it or stops the page, and stops for good after a person picks one.
 */
export function NextRoles({ rounds, days }: { rounds: NextRound[]; days: number }) {
  const first = Math.max(0, rounds.findIndex((round) => round.companies.length > 0));
  const [at, setAt] = useState(first);
  const [picked, setPicked] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const timed = rounds.filter((round) => round.companies.length > 0).length > 1;
  useEffect(() => {
    if (picked || !timed || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      const area = box.current?.closest(".mo-next") ?? box.current;
      if (!document.hidden && !document.documentElement.hasAttribute("data-still") && !area?.matches(":hover, :focus-within")) {
        setAt((value) => {
          for (let step = 1; step <= rounds.length; step += 1) {
            const index = (value + step) % rounds.length;
            if (rounds[index].companies.length) return index;
          }
          return value;
        });
      }
    }, EVERY);
    return () => clearInterval(timer);
  }, [picked, timed, rounds]);

  return (
    <div className={`nx${picked ? " is-picked" : ""}`} ref={box}>
      <div className="nx-tabs" role="group" aria-label="Choose a round">
        {rounds.map((round, index) => (
          <button key={round.key} type="button" aria-label={round.label} aria-pressed={index === at} onClick={() => { setAt(index); setPicked(true); }}>
            <span>{round.short}</span>
            {timed ? <i key={index === at ? `on-${at}` : "off"} /> : null}
          </button>
        ))}
      </div>
      <div className="nx-stage">
        {rounds.map((round, index) => {
          const companies = round.companies.slice(0, 3);
          const size = companies.length > 1 ? " nx-many" : companies.length === 1 ? " nx-one" : "";
          return (
            <div key={round.key} className={`nx-face${index === at ? " is-on" : ""}${size}`} inert={index !== at}>
              {companies.length ? companies.map((company) => (
                <div key={company.id} className="nx-item">
                  <Link className="nx-co" href={company.slug ? `/company/${company.slug}` : "/raises"}>
                    <HeroLogo domain={company.domain || ""} name={company.name} size={companies.length > 1 ? 28 : 32} />
                    <b>{company.name}</b>
                    <span>
                      {company.roundLabel}{company.roundInferred ? " est." : ""}
                      {company.amountUsd ? `, ${formatAmount(company.amountUsd)}` : ""}
                      {`, ${dayMonth(company.announcedOn)}`}
                    </span>
                  </Link>
                  {company.sector != null ? <p className="nx-sector">{company.sector}</p> : null}
                  <ul className="nx-roles">
                    {company.roles.map((role, roleIndex) => (
                      <li key={`${role.role}-${roleIndex}`}>
                        <b>{role.role}</b>
                        <span>{role.percent}</span>
                        {role.listedNow ? null : <em>no open job yet</em>}
                      </li>
                    ))}
                  </ul>
                  {company.why != null ? <p className="nx-why"><b>Why:</b> {company.why}</p> : null}
                </div>
              )) : (
                <p className="nx-empty">
                  No guess yet for a {round.key === "series_d_plus" ? "Series D or later" : round.label} raise in the last {days} days.
                  {round.without > 0 ? ` ${round.without} ${round.without === 1 ? "company" : "companies"} raised. We know too little about their job boards.` : ""}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
