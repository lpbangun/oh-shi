import Link from "next/link";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, GROUP_ORDER, type HeroTile, type OverviewStats } from "@/lib/home/overview-stats";
import { siteShot } from "@/lib/home/site-shots";
import { SHORT_INSTRUCTION } from "@/lib/connect-agent";
import { CopyButton } from "../connect/CopyButton";
import { DotField } from "./DotField";
import { HeroLogo } from "./HeroLogo";
import { SwapTiles } from "./SwapTiles";
import type { Look } from "@/lib/look";
import "./hero.css";
import "./hero-looks.css";
import "./light.css";
import "./pop.css";

const n = (v: number) => v.toLocaleString("en-US");

/** The company's own site with a white card: what it raised, or the role that it posted. */
function Tile({ tile }: { tile: HeroTile }) {
  const shot = siteShot(tile.domain);
  return (
    <Link href={tile.kind === "role" ? `/job/${tile.id}` : tile.slug ? `/company/${tile.slug}` : "/raises"} className={`hero-tile hero-tile-${tile.kind}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shot ? <img className="hero-shot" src={shot} alt="" width={480} height={300} decoding="async" /> : null}
      <span className="hero-card">
        <span className="hero-tile-head"><HeroLogo domain={tile.domain} name={tile.company} size={26} /><span className="hero-tile-name">{tile.company}</span></span>
        {tile.kind === "raise" ? (
          <span className="hero-tile-title"><b>{tile.amount}</b> {tile.round === "raised" ? "raised" : tile.round}{tile.roles ? `, ${n(tile.roles)} roles` : ""}</span>
        ) : (
          <><span className="hero-tile-title">{tile.title}</span><span className="hero-tile-when">Posted {tile.date}</span></>
        )}
        <span className="hero-tile-go">{tile.kind === "role" ? "Open the job post" : tile.slug ? "See the company" : "See the raise"} <i aria-hidden="true">→</i></span>
      </span>
    </Link>
  );
}

function SearchBox({ s }: { s: OverviewStats | null }) {
  return (
    <>
      <form className="hero-search" action="/postings" method="get" role="search">
        <input className="hero-input" type="search" name="q" placeholder="Role, company or city" aria-label="Search roles" autoComplete="off" />
        <button type="submit" className="a-btn hero-go">Search</button>
      </form>
      <div className="hero-chips">
        {(s?.families.slice(0, 2) ?? []).map((c) => (
          <Link key={c.family} className="a-chip" href={`/postings?family=${encodeURIComponent(c.family)}`}>{c.family} <span className="a-mono">{n(c.count)}</span></Link>
        ))}
        <Link className="a-chip" href="/postings?country=ca">Canada</Link>
        <Link className="a-chip" href="/postings?remote=1">Remote</Link>
        <Link className="a-chip" href="/raises">Raised this month</Link>
      </div>
    </>
  );
}

export async function HeroSection({ look }: { look: Look }) {
  let s: OverviewStats | null = null;
  try {
    s = await getOverviewStats(env.DB);
  } catch {
    s = null;
  }
  const checked = s ? formatEt(s.checkedAt) : null;
  const tiles = s?.tiles ?? [];
  const shown = tiles.filter((tile) => siteShot(tile.domain)).slice(0, 18);
  const fresh = s ? GROUP_ORDER.map((group) => s.fresh[group]) : [];

  return (
    <section className={`hero hero-${look}`}>
      {look === "pop" ? (
        <div className="pop-blocks" aria-hidden="true"><i>{s ? <DotField open={s.open} fresh={fresh} onBlue /> : null}</i><i /><i><b /><b /><b /></i></div>
      ) : null}
      <div className={look === "glass" ? "hero-inner glass" : "hero-inner"}>
        <h1 className="a-h1 hero-h1">{s && s.open > 0 ? <>Search {n(s.open)} open roles at {n(s.companies)} funded startups.</> : "Search open roles at funded startups."}</h1>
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
      </div>
      {shown.length && look === "pop" ? <SwapTiles>{shown.map((tile) => <Tile key={tile.company} tile={tile} />)}</SwapTiles> : null}
      {shown.length && look === "paint" ? <SwapTiles places={1}>{shown.map((tile) => <Tile key={tile.company} tile={tile} />)}</SwapTiles> : null}
      {s && look === "paint" ? (
        <div className="hero-strip" aria-label="Companies with the most open roles" role="group">
          <ul>{s.top.map((c) => <li key={c.slug}><Link href={`/company/${c.slug}`}><span>{c.name}</span><span>{n(c.count)} open</span><HeroLogo domain={c.domain} name={c.name} size={34} /></Link></li>)}</ul>
        </div>
      ) : null}
      {s && look === "pop" ? <p className="hero-key">Each dot is one open role. The {n(fresh.reduce((a, b) => a + b, 0))} large dots were posted in the last 7 days.</p> : null}
    </section>
  );
}
