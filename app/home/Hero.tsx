import Link from "next/link";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, type HeroTile, type OverviewStats } from "@/lib/home/overview-stats";
import { SHORT_INSTRUCTION } from "@/lib/connect-agent";
import { CopyButton } from "../connect/CopyButton";
import { HeroLogo } from "./HeroLogo";
import "./hero.css";

const n = (v: number) => v.toLocaleString("en-US");
const SLOTS = ["hero-t0", "hero-t1", "hero-t2", "hero-t3", "hero-t4", "hero-t5"];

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

export async function HeroSection() {
  let s: OverviewStats | null = null;
  try {
    s = await getOverviewStats(env.DB);
  } catch {
    s = null;
  }
  const checked = s ? formatEt(s.checkedAt) : null;
  const raises = (s?.tiles ?? []).filter((tile) => tile.kind === "raise").slice(0, 3);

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
        <div className="hero-agent">
          <div className="hero-agent-head">
            <h2 className="hero-agent-title">Or paste this to your AI agent</h2>
            <Link href="/connect">Steps for each app</Link>
          </div>
          <div className="hero-agent-line">
            <p id="hero-instruction">{SHORT_INSTRUCTION}</p>
            <CopyButton text={SHORT_INSTRUCTION} label="Copy" targetId="hero-instruction" primary />
          </div>
        </div>
        {raises.length ? (
          <div className="hero-raises">
            <h2 className="hero-raises-title">Just raised</h2>
            <ul>
              {raises.map((tile) => (
                <li key={tile.company}>
                  <Link href={tile.slug ? `/company/${tile.slug}` : "/raises"}><span>{tile.company}</span><span className="a-mono">{tile.amount} {tile.round}</span></Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
