"use client";

import Link from "@/app/components/SiteLink";
import type { NextCompany } from "@/lib/home/next-by-round";
import { shortTitle } from "@/lib/likely-roles";
import { Fragment } from "react";
import { HeroLogo } from "./HeroLogo";

const sentenceText = (company: NextCompany) =>
  company.sentence.reduce((sum, part) => sum + part.text.length, 0);
const sentenceKind = (company: NextCompany) => {
  const length = sentenceText(company);
  return length < 95 ? "short" : length < 125 ? "mid" : "long";
};

/** One company as one sentence, shared by the home block and the top of /raises. */
export function NextSentence({ company, logoSize = 44 }: { company: NextCompany; logoSize?: number }) {
  return (
    <p className="nx-say" data-len={sentenceKind(company)}>
      {company.sentence.map((part, index) => part.name ? (
        <Link key={index} className="nx-co" href={company.href}>
          <HeroLogo domain={company.domain || ""} name={part.text} size={logoSize} />
          {part.text}
        </Link>
      ) : part.dim ? <span key={index} className="nx-dim">{part.text}</span> : <Fragment key={index}>{part.text}</Fragment>)}
    </p>
  );
}

/** Real open jobs under the guess. The third link and its comma hide on a narrow home block with CSS. */
export function NextOpen({ open }: { open: NextCompany["open"] }) {
  if (!open.length) return null;
  return (
    <p className="nx-open">
      <span className="nx-open-label">Open now:</span>{" "}
      {open.map((job, index) => {
        const title = shortTitle(job.title);
        const extra = index >= 2 ? " nx-open-extra" : "";
        return (
          <Fragment key={`${job.href}-${index}`}>
            {index > 0 ? <span className={`nx-open-sep${extra}`}>, </span> : null}
            {job.href.startsWith("/")
              ? <Link className={`nx-open-link${extra}`} href={job.href}>{title}</Link>
              : <a className={`nx-open-link${extra}`} href={job.href} target="_blank" rel="noreferrer">{title}</a>}
          </Fragment>
        );
      })}
    </p>
  );
}
