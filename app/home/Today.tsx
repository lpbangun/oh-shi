import Link from "next/link";
import { env } from "cloudflare:workers";
import { getNewPostings, type NewPostings } from "@/lib/home/new-postings";
import type { NewPostingGroup } from "@/lib/home/new-postings-pick";
import { getPeopleHiring, type PeopleHiring } from "@/lib/home/people-hiring";
import { PostingLogo } from "./PostingLogo";
import { Signals } from "./Signals";
import "./today.css";

const ROWS = 10;
const n = (value: number) => value.toLocaleString("en-US");
const roles = (count: number) => `${n(count)} ${count === 1 ? "role" : "roles"}`;

/** "4 h ago" inside a day, "2 d ago" after it. */
export function ago(value: string, now: number) {
  const hours = Math.max(0, Math.floor((now - Date.parse(value)) / 3_600_000));
  return hours < 1 ? "just now" : hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}

const place = (locations: string[]) => locations.length > 1 ? `${locations.length} locations` : (locations[0] || "").split(/;|\|/)[0].trim();

function CompanyRow({ group, now }: { group: NewPostingGroup; now: number }) {
  const [lead, ...rest] = group.roles;
  return (
    <li className="td-row">
      <PostingLogo domain={group.domain} name={group.company} />
      <div className="td-text">
        <Link className="td-title" href={`/job/${lead.id}`}>{lead.title}</Link>
        <p className="td-sub">
          <Link href={`/company/${group.slug}`}>{group.company}</Link>
          {place(lead.locations) ? ` · ${place(lead.locations)}` : ""}{group.stage ? ` · ${group.stage}` : ""}
        </p>
        {rest.length ? (
          <p className="td-also">
            Also {rest.slice(0, 2).map((role, index) => (
              <span key={role.id}>{index ? ", " : ""}<Link href={`/job/${role.id}`}>{role.title}</Link></span>
            ))}
            {rest.length > 2 ? <> and <Link href={`/company/${group.slug}`}>{rest.length - 2} more</Link></> : null}
          </p>
        ) : null}
      </div>
      <div className="td-meta">
        {lead.pay ? <span className="td-pay">{lead.pay}</span> : null}
        <time className="a-mono" dateTime={lead.publishedAt}>{ago(lead.publishedAt, now)}</time>
      </div>
    </li>
  );
}

function Postings({ data }: { data: NewPostings | null }) {
  const now = new Date().getTime();
  const rows = data?.groups.slice(0, ROWS) ?? [];
  return (
    <section className="td-jobs" id="postings" aria-labelledby="td-jobs-title">
      <div className="td-head">
        <h2 className="a-h3" id="td-jobs-title">{!data || data.days === 1 ? "New jobs today" : `New jobs in the last ${data.days} days`}</h2>
        {data && data.roles ? <p className="td-note">{roles(data.roles)} at {n(data.companies)} {data.companies === 1 ? "company" : "companies"}{data.days === 1 ? " in the last 24 hours" : ""}</p> : null}
      </div>
      {rows.length ? <ul className="td-list">{rows.map((group) => <CompanyRow key={group.slug} group={group} now={now} />)}</ul>
        : <p className="td-empty">No company published a new role in the last 7 days.</p>}
      <Link href="/postings" className="a-btn a-btn-ghost td-all">See all open jobs</Link>
    </section>
  );
}

/** Directly below the search: today's jobs on the wide side, the latest signals beside them. */
export async function TodaySection() {
  const [jobs, people] = await Promise.all([
    getNewPostings(env.DB).catch((error): NewPostings | null => { console.error("new postings failed", error); return null; }),
    getPeopleHiring(env.DB).catch((error): PeopleHiring | null => { console.error("signals failed", error); return null; }),
  ]);
  const signals = people && people.total + people.raises.length > 0 ? people : null;
  return (
    <div className={signals ? "a-wrap td" : "a-wrap td td-solo"}>
      <Postings data={jobs} />
      {signals ? <Signals people={signals} /> : null}
    </div>
  );
}
