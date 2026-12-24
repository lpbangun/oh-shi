"use client";

import { logoUrl } from "@/lib/site-icon";
import { useState } from "react";

/**
 * Favicon from the employer's own domain, falling back to a monogram.
 * Shown to identify the employer whose posting we link to — nominative use.
 */
export function CompanyLogo({ domain, name }: { domain: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const monogram = name.slice(0, 2).toUpperCase();

  if (!domain || failed) {
    return <span className="logo" aria-hidden="true"><span>{monogram}</span></span>;
  }
  return (
    <span className="logo" aria-hidden="true">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={logoUrl(domain)}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setFailed(true)}
      />
    </span>
  );
}
