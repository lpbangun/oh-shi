"use client";

import { useState } from "react";

/** Employer favicon (nominative use) with a monogram fallback. Same source as CompanyLogo. */
export function HeroLogo({ domain, name, size = 30 }: { domain: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (!domain || failed) {
    return <span className="a-logo" style={style} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  }
  return (
    <span className="a-logo" style={style} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`}
        alt="" loading="lazy" decoding="async" width={Math.round(size * 0.7)} height={Math.round(size * 0.7)}
        onError={() => setFailed(true)}
      />
    </span>
  );
}
