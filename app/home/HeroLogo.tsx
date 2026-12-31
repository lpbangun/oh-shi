"use client";

import { markLetters, markTone } from "@/lib/home/company-mark";
import { logoUrl } from "@/lib/site-icon";
import { useEffect, useRef, useState } from "react";

/** Employer favicon (nominative use) with a monogram fallback. */
export function HeroLogo({ domain, name, size = 30 }: { domain: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // An error that fires before hydration never reaches onError: check once mounted.
  useEffect(() => {
    const element = image.current;
    if (element && element.complete && element.naturalWidth === 0) setFailed(true);
  }, []);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (!domain || failed) {
    return <span className="a-logo a-mark" data-tone={markTone(name)} style={style} aria-hidden="true">{[...markLetters(name)][0]}</span>;
  }
  return (
    <span className="a-logo" style={style} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={image}
        src={logoUrl(domain)}
        alt="" loading="lazy" decoding="async" width={Math.round(size * 0.7)} height={Math.round(size * 0.7)}
        onError={() => setFailed(true)}
      />
    </span>
  );
}
