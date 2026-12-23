"use client";

import { useEffect, useRef, useState } from "react";

/** Employer favicon (nominative use) with a monogram fallback. Same source as CompanyLogo. */
export function HeroLogo({ domain, name, size = 30 }: { domain: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // The icon service answers with a small globe when it has no icon: 16 pixels wide, in place of the 64 that we ask for.
  // An error that fires before hydration never reaches onError: check once mounted.
  useEffect(() => {
    const element = image.current;
    if (element && element.complete && element.naturalWidth <= 16) setFailed(true);
  }, []);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (!domain || failed) {
    return <span className="a-logo" style={style} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  }
  return (
    <span className="a-logo" style={style} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={image}
        src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`}
        alt="" loading="lazy" decoding="async" width={Math.round(size * 0.7)} height={Math.round(size * 0.7)}
        onError={() => setFailed(true)}
        onLoad={(event) => { if (event.currentTarget.naturalWidth <= 16) setFailed(true); }}
      />
    </span>
  );
}
