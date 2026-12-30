"use client";

import { useState } from "react";
import type { OneClick } from "@/lib/connect-agent";
import { AppLogo } from "./AppLogo";

/** A plain link, so it also works before the page is ready. An app without a filled-in form gets the link copied first. */
export function OneClickButton({ app }: { app: OneClick }) {
  const [copied, setCopied] = useState(false);
  const web = app.href.startsWith("https:");
  return (
    <>
      <a className={app.id === "claude" ? "a-btn cn-go" : "a-btn a-btn-ghost cn-go"} href={app.href} aria-describedby={`cn-one-${app.id}`}
        {...(web ? { target: "_blank", rel: "noopener" } : {})}
        onClick={() => { if (app.copyFirst) navigator.clipboard?.writeText(app.copyFirst).then(() => setCopied(true), () => undefined); }}>
        <AppLogo id={app.id} />{app.action}{web ? <span className="cn-sr"> (opens a new tab)</span> : null}
      </a>
      {app.copyFirst ? <span className="cn-sr" role="status">{copied ? "The link is copied." : ""}</span> : null}
    </>
  );
}
