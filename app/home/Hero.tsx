import Link from "next/link";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, GROUP_ORDER, type HeroTile, type OverviewStats } from "@/lib/home/overview-stats";
import { siteShot } from "@/lib/home/site-shots";
import { SHORT_INSTRUCTION } from "@/lib/connect-agent";
import { CopyButton } from "../connect/CopyButton";
import { DotField } from "./DotField";
import { HeroLogo } from "./HeroLogo";
import { HeroSearch } from "./HeroSearch";
import { SwapTiles } from "./SwapTiles";
import type { Look } from "@/lib/look";
import "./hero.css";
import "./hero-looks.css";
import "./light.css";
import "./pop.css";

const n = (v: number) => v.toLocaleString("en-US");

/** The company's own site with a white card: what it raised, or the role that it posted. */
function Tile({ tile, copy }: { tile: HeroTile; copy?: boolean }) {
  const shot = siteShot(tile.domain);
  return (
    <Link href={tile.kind === "role" ? `/job/${tile.id}` : tile.slug ? `/company/${tile.slug}` : "/raises"} className={`hero-tile hero-tile-${tile.kind}`} tabIndex={copy ? -1 : undefined}>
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

/** Two columns that move very slowly, the left one up and the right one down. The second copy closes the loop. */
function Drift({ tiles }: { tiles: HeroTile[] }) {
  return (
    <div className="hero-drift">
      {[0, 1].map((side) => {
        const own = tiles.filter((_, index) => index % 2 === side);
        return (
          <div className="hero-col" key={side}>
            <div className="hero-track" style={{ animationDuration: `${own.length * 34}s` }}>
              {[false, true].map((copy) => <div key={String(copy)} aria-hidden={copy || undefined}>{own.map((tile) => <Tile key={tile.company} tile={tile} copy={copy} />)}</div>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The side of the companies: one bar for each week, as long as the number of roles listed in it. This week is at the top. */
function WeekBars({ weeks }: { weeks: OverviewStats["weeks"] }) {
  const most = Math.max(1, ...weeks.map((week) => week.total));
  return <span className="pop-weeks">{[...weeks].reverse().map((week) => <s key={week.start} style={{ width: `${Math.max(3, (week.total / most) * 100)}%` }} />)}</span>;
}

function SearchBox({ s }: { s: OverviewStats | null }) {
  return (
    <>
      <HeroSearch />
      <div className="hero-chips">
        {(s?.families.slice(0, 2) ?? []).map((c) => (
          <Link key={c.family} className="a-chip" href={`/postings?family=${encodeURIComponent(c.family)}`}>{c.family} <span className="a-mono">{n(c.count)}</span></Link>
        ))}
        <Link className="a-chip" href="/postings?country=ca">Canada</Link>
        <Link className="a-chip" href="/postings?remote=1">Remote</Link>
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
    <section className={`hero hero-${look}`} data-screen="Search">
      {look === "pop" ? (
        <div className="pop-blocks" aria-hidden="true"><i>{s ? <DotField open={s.open} fresh={fresh} onBlue /> : null}</i><i /><i>{s ? <WeekBars weeks={s.weeks} /> : null}</i></div>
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
            <h2 className="hero-agent-title">Let your AI agent find your jobs</h2>
          </div>
          <p className="hero-agent-how">Copy this line and paste it in Claude, ChatGPT or another agent.</p>
          <div className="hero-agent-line">
            <p id="hero-instruction">{SHORT_INSTRUCTION}</p>
            <CopyButton text={SHORT_INSTRUCTION} label="Copy the line" done="Copied. Now paste it" targetId="hero-instruction" primary />
            <Link href="/connect">Steps for each app</Link>
          </div>
        </div>
      </div>
      {shown.length && look === "pop" ? <Drift tiles={shown} /> : null}
      {shown.length && look === "paint" ? <SwapTiles places={1}>{shown.map((tile) => <Tile key={tile.company} tile={tile} />)}</SwapTiles> : null}
      {s && look === "paint" ? (
        <div className="hero-strip" aria-label="Companies with the most open roles" role="group">
          <ul>{s.top.map((c) => <li key={c.slug}><Link href={`/company/${c.slug}`}><span>{c.name}</span><span>{n(c.count)} open</span><HeroLogo domain={c.domain} name={c.name} size={34} /></Link></li>)}</ul>
        </div>
      ) : null}
      {s && look === "pop" ? <p className="hero-key">Left: each square is one open role, and the {n(fresh.reduce((a, b) => a + b, 0))} white ones were posted in the last 7 days. Right: each bar is one week of new roles.</p> : null}
    </section>
  );
}
