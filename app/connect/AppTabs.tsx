"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import type { ConnectApp } from "@/lib/connect-agent";
import { AppLogo } from "./AppLogo";
import { CopyButton } from "./CopyButton";

export function AppTabs({ apps }: { apps: ConnectApp[] }) {
  const [active, setActive] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  function move(event: KeyboardEvent) {
    const to = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: apps.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = (to + apps.length) % apps.length;
    setActive(next);
    tabs.current[next]?.focus();
  }
  return (
    <div>
      <div className="cn-tabs" role="tablist" aria-label="Your app" onKeyDown={move}>
        {apps.map((app, index) => (
          <button key={app.id} type="button" role="tab" id={`cn-tab-${app.id}`} aria-controls={`cn-panel-${app.id}`} aria-selected={index === active}
            tabIndex={index === active ? 0 : -1} ref={(node) => { tabs.current[index] = node; }}
            className={index === active ? "a-chip is-active" : "a-chip"} onClick={() => setActive(index)}><AppLogo id={app.id} size={16} />{app.name}</button>
        ))}
      </div>
      {apps.map((app, index) => (
        <div key={app.id} className="cn-panel" role="tabpanel" id={`cn-panel-${app.id}`} aria-labelledby={`cn-tab-${app.id}`} hidden={index !== active} tabIndex={0}>
          {app.steps ? <ol className="cn-steps">{app.steps.map((step) => <li key={step}>{step}</li>)}</ol> : null}
          {app.command ? (
            <>
              <p>Run this in your terminal:</p>
              <div className="cn-line"><code id={`cn-cmd-${app.id}`}>{app.command}</code><CopyButton text={app.command} label="Copy command" targetId={`cn-cmd-${app.id}`} /></div>
            </>
          ) : null}
          {app.note ? <p className="cn-note">{app.note}</p> : null}
        </div>
      ))}
    </div>
  );
}
