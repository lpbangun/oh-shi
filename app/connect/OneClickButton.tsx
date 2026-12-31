"use client";

import { useState } from "react";
import type { OneClick } from "@/lib/connect-agent";
import { AppLogo, AppMark } from "./AppLogo";

/** A plain link, so it also works before the page is ready. An app without a filled-in form gets the link copied first. */
export function OneClickButton({ app }: { app: OneClick }) {
  const [copied, setCopied] = useState(false);
  const web = app.href.startsWith("https:");
  return (
    <>
      <a className="a-btn cn-go" href={app.href} aria-describedby={`cn-one-${app.id}`}
        {...(web ? { target: "_blank", rel: "noopener" } : {})}
        onClick={() => { if (app.copyFirst) navigator.clipboard?.writeText(app.copyFirst).then(() => setCopied(true), () => undefined); }}>
        {/* The black logos would not show on the black button. */}
        {app.id === "claude" || app.id === "gemini" ? <AppLogo id={app.id} /> : <AppMark id={app.id} size={20} />}{app.action}{web ? <span className="cn-sr"> (opens a new tab)</span> : null}
      </a>
      {app.copyFirst ? <span className="cn-sr" role="status">{copied ? "The link is copied." : ""}</span> : null}
    </>
  );
}
