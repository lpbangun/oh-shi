import Link from "@/app/components/SiteLink";
import { getLookOut } from "@/lib/home/look-out";
import { LISTS, PLACES_MIN, WINDOW_DAYS, type ListName } from "@/lib/home/look-out-lists";
import { Hint } from "./Hint";
import { LookOutBlocks } from "./LookOutBlocks";
import "./lookout.css";

const SAYS: Record<ListName, string> = {
  again: `open jobs were posted more than once in ${WINDOW_DAYS} days (reposts)`,
  places: `roles are posted in ${PLACES_MIN} places or more, each place with its own post`,
  year: "open jobs were first posted more than a year ago",
  older: "open jobs are older than the date they show",
};
/** The same facts in few words, for a phone. */
const SHORT: Record<ListName, string> = {
  again: `open jobs posted more than once in ${WINDOW_DAYS} days`,
  places: `roles posted in ${PLACES_MIN} or more places`,
  year: "open jobs first posted over a year ago",
  older: "open jobs older than the date they show",
};
const time = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York" });

/** Repeated posts and old jobs. Counts and dates only: no verdict on a job or a company, and no reason. */
export async function LookOut() {
  const data = await getLookOut().catch((error) => { console.error("look out failed", error); return null; });
  const blocks = data ? LISTS.map((name) => ({ name, says: SAYS[name], short: SHORT[name], count: data.lists[name].length, examples: data.examples[name] })).filter((block) => block.examples.length) : [];
  // The footer links here, also when there is nothing to show.
  if (!data || !blocks.length) return <div id="old-jobs" />;
  return (
    <section className="lo" id="old-jobs" data-screen="What to Look Out For" aria-labelledby="lo-title">
      <header className="sec-head sec-before"><div className="a-wrap">
        <h2 className="a-h2" id="lo-title">What to Look Out For<span className="t-phone"> <Hint label="What do these counts show?">{`Some companies post the same job again and again, post one role one time for each city, or leave a job up for years. There can be a good reason: several openings, a job that is hard to fill, or software that posts it again. We show counts and dates only, from job boards that we could check. Updated ${time(data.at)} ET.`}</Hint></span></h2>
        <div className="lo-text">
          <p className="t-phone">Counts and dates only, from job boards we could check. There can be a good reason. <Link href="/how-it-works#counts">How we count</Link></p>
          <p className="t-wide">Some companies post the same job again and again (a repost), post one role one time for each city, or leave a job up for years. There can be a good reason: several openings, a job that is hard to fill, or software that posts it again. But many posts do not always mean many jobs.</p>
          <p className="lo-when t-wide">Counted only on job boards that we could check. Updated {time(data.at)} ET. <Link href="/how-it-works#counts">How we count</Link></p>
        </div>
      </div></header>
      <LookOutBlocks blocks={blocks} today={data.today} />
    </section>
  );
}
