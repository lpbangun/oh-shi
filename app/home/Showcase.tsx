"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ShowcaseCompany } from "@/lib/home/company-list";
import { HeroLogo } from "./HeroLogo";
import "./showcase.css";

const n = (value: number) => value.toLocaleString("en-US");

/** Company screens on the inside of a curve. Point at one to read its open roles and its latest raise. */
export function Showcase({ companies }: { companies: ShowcaseCompany[] }) {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const count = companies.length;
  useEffect(() => {
    if (picked || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => {
      if (!document.hidden && !document.documentElement.hasAttribute("data-still") && !box.current?.matches(":hover, :focus-within")) setAt((value) => (value + 1) % count);
    }, 5000);
    return () => clearInterval(timer);
  }, [picked, count]);
  const go = (next: number) => { setPicked(true); setAt((next + count) % count); };
  // The row has no end: each card takes the shorter way round.
  const place = (index: number) => ((index - at + Math.floor(count / 2) + count) % count) - Math.floor(count / 2);
  return (
    <div className="sc" ref={box}>
      <ul className="sc-row" style={{ "--count": count } as CSSProperties}>
        {companies.map((company, index) => {
          const step = place(index);
          return (
            <li key={company.slug} className="sc-card" style={{ "--d": step } as CSSProperties} data-near={Math.abs(step) <= 2 || undefined} data-centre={step === 0 || undefined} inert={Math.abs(step) > 1}>
              <Link href={`/company/${company.slug}`}>
                <span className="sc-screen">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={company.shot} alt="" width={960} height={600} loading="lazy" decoding="async" />
                  <span className="sc-facts">
                    <span><b>{n(company.open)}</b> open {company.open === 1 ? "role" : "roles"}{company.fresh ? `, ${n(company.fresh)} new this week` : ""}</span>
                    <span>{company.raise ? <><b>{company.raise}</b> latest raise{company.raisedOn ? `, ${company.raisedOn}` : ""}</> : "No raise on record"}</span>
                  </span>
                </span>
                <span className="sc-foot"><HeroLogo domain={company.domain} name={company.name} size={26} /><span className="sc-name">{company.name}</span><span className="sc-tag">{n(company.open)} open</span></span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="sc-nav">
        <button type="button" className="a-btn" onClick={() => go(at - 1)}>Previous</button>
        <span className="sc-marks" aria-hidden="true">{companies.map((company, index) => <i key={company.slug} className={index === at ? "is-on" : undefined} />)}</span>
        <button type="button" className="a-btn" onClick={() => go(at + 1)}>Next</button>
      </div>
    </div>
  );
}
