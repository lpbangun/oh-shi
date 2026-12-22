import Link from "next/link";
import { env } from "cloudflare:workers";
import { getNewPostings, type NewPostings } from "@/lib/home/new-postings";
import { NewJobsPager, type JobCard } from "./NewJobsPager";
import "./newjobs.css";

const MAX = 80;
const n = (value: number) => value.toLocaleString("en-US");

/** "4 h ago" inside a day, "2 d ago" after it. */
function ago(value: string, now: number) {
  const hours = Math.max(0, Math.floor((now - Date.parse(value)) / 3_600_000));
  return hours < 1 ? "just now" : hours < 24 ? `${hours} h ago` : `${Math.floor(hours / 24)} d ago`;
}
const place = (locations: string[]) => locations.length > 1 ? `${locations.length} locations` : (locations[0] || "").split(/;|\|/)[0].trim();

/** Below the signals: one card for each company that posted, newest first, in pages. */
export async function NewJobsSection() {
  const data = await getNewPostings(env.DB).catch((error): NewPostings | null => { console.error("new postings failed", error); return null; });
  const now = new Date().getTime();
  const cards: JobCard[] = (data?.week ?? []).slice(0, MAX).map((group) => {
    const [lead, ...rest] = group.roles;
    return {
      slug: group.slug, company: group.company, domain: group.domain, stage: group.stage, id: lead.id, title: lead.title,
      place: place(lead.locations), pay: lead.pay, when: ago(lead.publishedAt, now), iso: lead.publishedAt, more: rest.length,
    };
  });
  return (
    <section className="a-wrap nj" id="postings" aria-labelledby="nj-title">
      <div className="nj-head">
        <h2 className="a-h2" id="nj-title">{!data || data.days === 1 ? "New jobs today" : `New jobs in the last ${data.days} days`}</h2>
        {data?.roles ? <p>{n(data.companies)} companies posted {n(data.roles)} roles in the last {data.days === 1 ? "24 hours" : `${data.days} days`}. The next pages go back 7 days.</p> : null}
      </div>
      {cards.length ? <NewJobsPager cards={cards} /> : <p className="nj-empty">No company published a new role in the last 7 days. <Link className="a-link" href="/postings">See all open jobs</Link></p>}
    </section>
  );
}
