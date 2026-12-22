"use client";

import { useId, useState } from "react";
import type { SignalCompany } from "@/lib/home/signal-feed";
import { HeroLogo } from "./HeroLogo";

const FIRST = 9;

/** The white card inside the black section: one row for each company, the open row shows the company and the person. */
export function SignalsAccordion({ unposted, others, stats }: { unposted: SignalCompany[]; others: SignalCompany[]; stats: Array<{ value: string; label: string }> }) {
  const items = [...unposted, ...others];
  const [open, setOpen] = useState<string | null>(items[0]?.key ?? null);
  const [all, setAll] = useState(false);
  const uid = useId();
  return (
    <div className="sa">
      <dl className="sa-stats">{stats.map((stat) => <div key={stat.label}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>)}</dl>
      <ul className="sa-list">
        {(all ? items : items.slice(0, FIRST)).map((item) => {
          const isOpen = open === item.key, panel = `${uid}-${item.key}`;
          return (
            <li key={item.key} className={isOpen ? "sa-item is-open" : "sa-item"}>
              <button type="button" className="sa-row" aria-expanded={isOpen} aria-controls={panel} onClick={() => setOpen(isOpen ? null : item.key)}>
                <HeroLogo domain={item.domain} name={item.company} size={36} />
                <span className="sa-co">{item.company}</span>
                <span className="sa-role">{item.roles.length ? `${item.roles[0]}${item.roles.length > 1 ? ` and ${item.roles.length - 1} more` : ""}` : "Hiring, no role named"}</span>
                {item.unposted ? <span className="sa-mark">Not on its job board</span> : <span className="sa-mark sa-mark-off">Has a job board</span>}
                <time dateTime={item.people[0].iso}>{item.people[0].date}</time>
                <span className="sa-toggle" aria-hidden="true">{isOpen ? "−" : "+"}</span>
              </button>
              {isOpen ? (
                <div className={item.shot ? "sa-panel" : "sa-panel sa-panel-solo"} id={panel} role="region" aria-label={`${item.company} detail`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {item.shot ? <img className="sa-shot" src={item.shot} alt={`Home page of ${item.company}`} width={960} height={600} /> : null}
                  <div className="sa-detail">
                    <p className="sa-say">{item.people[0].name} says {item.company} {item.roles.length ? <>looks for: {item.roles.join(", ")}.</> : "is hiring."}</p>
                    <p className="sa-why">{item.unposted ? "The job board of the company did not show this when we checked it. The person who wrote the post is the way in." : "The company also has open roles on its job board."}{item.people[0].dm ? " The person asks for a direct message." : ""}</p>
                    {item.people.map((person) => (
                      <a key={person.id} className="a-btn" href={person.url} target="_blank" rel="noreferrer" aria-label={`Open the post by ${person.name} at ${item.company}`}>Open the post{person.title ? ` by the ${person.title}` : ""}</a>
                    ))}
                    {item.domain ? <a className="a-link" href={`https://${item.domain}`} target="_blank" rel="noreferrer">Visit {item.domain}</a> : null}
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {items.length > FIRST && !all ? <button type="button" className="sa-more" onClick={() => setAll(true)}>Show {items.length - FIRST} more companies</button> : null}
    </div>
  );
}
