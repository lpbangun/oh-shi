"use client";

import { markLetters, markTone } from "@/lib/home/company-mark";
import { logoUrl } from "@/lib/site-icon";
import { useEffect, useRef, useState } from "react";

/** The employer's own icon (nominative use), a letter when there is none. */
export function PostingLogo({ domain, name }: { domain: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const img = useRef<HTMLImageElement | null>(null);
  const mono = [...markLetters(name)][0];
  // The server-rendered img can fail before hydration, so re-check once mounted.
  useEffect(() => {
    const el = img.current;
    if (el && el.complete && el.naturalWidth === 0) setFailed(true);
  }, []);
  if (!domain || failed) return <span className="a-logo a-mark" data-tone={markTone(name)} aria-hidden="true">{mono}</span>;
  return (
    <span className="a-logo" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={img} src={logoUrl(domain)} alt="" width={30} height={30}
        loading="lazy" decoding="async" onError={() => setFailed(true)} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
    </span>
  );
}
