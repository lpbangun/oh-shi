"use client";

import { useState } from "react";

/** Employer favicon in the Design A logo tile, with a monogram fallback. Nominative use only. */
export function LongOpenLogo({ domain, name, size = 30 }: { domain: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const style = { width: size, height: size };
  if (!domain || failed) {
    return <span className="a-logo" style={style} aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>;
  }
  return (
    <span className="a-logo" style={style} aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`}
        alt=""
        width={size - 8}
        height={size - 8}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    </span>
  );
}
