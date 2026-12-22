"use client";

import { useEffect, useRef, useState } from "react";

/** Favicon from the employer's own domain (nominative use), monogram fallback. */
export function PostingLogo({ domain, name }: { domain: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement | null>(null);
  const mono = (name.trim()[0] || "?").toUpperCase();
  // The server-rendered img can fail before hydration, so re-check once mounted.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, []);
  if (!domain || failed) return <span className="a-logo" aria-hidden="true">{mono}</span>;
  return (
    <span className="a-logo" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={img} src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64`} alt="" width={30} height={30}
        loading="lazy" decoding="async" onError={() => setFailed(true)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
    </span>
  );
}
