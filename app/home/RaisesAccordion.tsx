"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { siteShot } from "@/lib/home/site-shots";
import "./raises.css";

export type RaiseItem = {
  id: string; name: string; domain: string | null; round: string; amount: string;
  date: string; longDate: string; iso: string; roles: number; href: string;
};

export function RaiseLogo({ domain, name, large = false }: { domain: string | null; name: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  const mono = name.slice(0, 1).toUpperCase();
  return (
    <span className={large ? "a-logo rb-logo-lg" : "a-logo"} aria-hidden="true">
      {domain && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=${large ? 128 : 64}`}
          alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : mono}
    </span>
  );
}

const rolesText = (n: number) => (n === 0 ? "no board yet" : `${n} ${n === 1 ? "role" : "roles"} open`);

function roundPhrase(round: string) {
  if (round === "IPO") return "an IPO";
  if (round.startsWith("Series")) return `a ${round}`;
  if (round === "New round") return "a new round";
  return `a ${round.toLowerCase()} round`;
}

export function RaisesAccordion({ items }: { items: RaiseItem[] }) {
  const [open, setOpen] = useState<string | null>(items[0]?.id ?? null);
  const uid = useId();
  return (
    <ul className="rb-list">
      {items.map((item) => {
        const isOpen = open === item.id;
        const panelId = `${uid}-${item.id}`;
        return (
          <li key={item.id} className={isOpen ? "rb-item is-open" : "rb-item"}>
            <button type="button" className="rb-row" aria-expanded={isOpen} aria-controls={panelId}
              onClick={() => setOpen(isOpen ? null : item.id)}>
              <span className="rb-name"><RaiseLogo domain={item.domain} name={item.name} /><span>{item.name}</span></span>
              <span className="a-num rb-amount">{item.amount}</span>
              <span className="rb-round">{item.round}</span>
              <time className="a-mono rb-date" dateTime={item.iso}>{item.date}</time>
              <span className="a-pill rb-pill">{rolesText(item.roles)}</span>
              <span className="rb-toggle" aria-hidden="true">{isOpen ? "−" : "+"}</span>
            </button>
            {isOpen ? (
              <div className="rb-panel" id={panelId} role="region" aria-label={`${item.name} detail`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {siteShot(item.domain) ? <img className="rb-shot" src={siteShot(item.domain) as string} alt={`Home page of ${item.name}`} width={960} height={600} loading="lazy" /> : <div className="rb-tile">
                  <RaiseLogo domain={item.domain} name={item.name} large />
                  <span className="a-mono rb-tile-domain">{item.domain || "domain not listed"}</span>
                </div>}
                <div className="rb-detail">
                  <p className="rb-sentence">
                    {item.name} raised {item.amount === "Undisclosed" ? "an undisclosed amount" : item.amount} in {roundPhrase(item.round)} on {item.longDate}
                    {item.roles > 0 ? ` and has ${item.roles} ${item.roles === 1 ? "role" : "roles"} open today.` : " and has no job board on OH SHI yet."}
                  </p>
                  <div className="rb-stats">
                    <div className="rb-stat"><b className="a-num">{item.amount}</b><span className="a-mono">Raised</span></div>
                    <div className="rb-stat"><b className="a-num">{item.roles}</b><span className="a-mono">Roles open today</span></div>
                    <div className="rb-stat"><b className="a-num">{item.date}</b><span className="a-mono">Announced</span></div>
                  </div>
                  <div className="rb-actions">
                    <Link className="a-btn rb-cta" href={item.href}>See the open roles</Link>
                    {item.domain ? <a className="a-link" href={`https://${item.domain}`} target="_blank" rel="noreferrer">Visit {item.domain}</a> : null}
                  </div>
                </div>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
