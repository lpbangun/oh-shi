import Link from "next/link";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, type HeroTile, type OverviewStats } from "@/lib/home/overview-stats";
import { getPeopleHiring, type PeopleHiring } from "@/lib/home/people-hiring";
import { HeroLogo } from "./HeroLogo";
import { PeopleHiringList } from "./PeopleHiring";
import "./hero.css";

const n = (v: number) => v.toLocaleString("en-US");
const SLOTS = ["hero-t0", "hero-t1", "hero-t2", "hero-t3", "hero-t4", "hero-t5", "hero-t6", "hero-t7"];

function Tile({ tile, slot }: { tile: HeroTile; slot: string }) {
  const href = tile.slug ? `/company/${tile.slug}` : "/raises";
  return (
    <Link href={href} className={`hero-tile ${slot}`} tabIndex={-1} aria-hidden="true">
      <span className="hero-tile-head">
        <HeroLogo domain={tile.domain} name={tile.company} size={22} />
        <span className="hero-tile-name">{tile.company}</span>
      </span>
      {tile.kind === "raise" ? (
        <span className="hero-tile-mono">
          {tile.amount} {tile.round}{tile.roles ? ` · ${n(tile.roles)} roles` : ""}
        </span>
      ) : (
        <>
          <span className="hero-tile-title">{tile.title}</span>
          <span className="hero-tile-loc">{tile.location}</span>
          <span className="hero-tile-mono">{tile.date}</span>
        </>
      )}
    </Link>
  );
}

function SearchBox({ s }: { s: OverviewStats | null }) {
  const chips = s ? s.families.slice(0, 2) : [];
  return (
    <>
      <form className="hero-search" action="/postings" method="get" role="search">
        <input className="hero-input" type="search" name="q" placeholder="Role, company or city"
          aria-label="Search roles" autoComplete="off" />
        {s && s.open > 0 ? <span className="a-mono hero-hint">Search {n(s.open)} roles</span> : null}
        <button type="submit" className="hero-sr">Search</button>
      </form>
      <div className="hero-chips">
        {chips.map((c) => (
          <Link key={c.family} className="a-chip" href={`/postings?family=${encodeURIComponent(c.family)}`}>
            {c.family} <span className="a-mono">{n(c.count)}</span>
          </Link>
        ))}
        <Link className="a-chip" href="/postings?country=ca">Canada</Link>
        <Link className="a-chip" href="/postings?remote=1">Remote</Link>
        <Link className="a-chip" href="/raises">Raised this month</Link>
      </div>
    </>
  );
}

/** The lead of the page when people said they are hiring in the last 14 days. */
function PeopleHero({ people, s }: { people: PeopleHiring; s: OverviewStats | null }) {
  return (
    <section className="pp-hero">
      <div className="a-wrap">
        <div className="pp-top">
          <div>
            <h1 className="a-h1">{n(people.total)} {people.total === 1 ? "person" : "people"} said they are hiring in the last {people.windowDays} days.</h1>
            <p className="pp-lede">Founders and team leads at startups, in their own public posts. Open the post and write to them directly.</p>
          </div>
          <div className="pp-search">
            <span className="pp-search-label">Or search every open role we read from company job boards</span>
            <SearchBox s={s} />
          </div>
        </div>
        <PeopleHiringList people={people} />
      </div>
    </section>
  );
}

export async function HeroSection() {
  let s: OverviewStats | null = null;
  try {
    s = await getOverviewStats(env.DB);
  } catch {
    s = null;
  }
  const checked = s ? formatEt(s.checkedAt) : null;
  let people: PeopleHiring | null = null;
  try {
    people = await getPeopleHiring(env.DB);
  } catch {
    people = null;
  }
  if (people && people.total > 0) return <PeopleHero people={people} s={s} />;

  return (
    <section className="hero">
      {s && s.tiles.length > 0 ? (
        <div className="hero-tiles" aria-hidden="true">
          {s.tiles.slice(0, SLOTS.length).map((t, i) => <Tile key={`${t.company}-${i}`} tile={t} slot={SLOTS[i]} />)}
        </div>
      ) : null}
      <div className="hero-inner">
        {s && s.open > 0 ? (
          <h1 className="a-h1 hero-h1">Search {n(s.open)} open roles at {n(s.companies)} funded startups.</h1>
        ) : (
          <h1 className="a-h1 hero-h1">Search open roles at funded startups.</h1>
        )}
        <p className="hero-sub">
          Every role is read from its company&rsquo;s careers page.
          {checked ? <> Checked at <span className="a-mono hero-sub-mono">{checked} ET</span>.</> : null}
        </p>
        <SearchBox s={s} />
      </div>
    </section>
  );
}
