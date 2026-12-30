import Link from "@/app/components/SiteLink";
import { env } from "cloudflare:workers";
import { getOverviewStats, formatEt, GROUP_ORDER, type HeroTile, type OverviewStats } from "@/lib/home/overview-stats";
import { getShots } from "@/lib/home/load-shots";
import { shotUrl } from "@/lib/home/site-shots";
import { AGENT_INSTRUCTION, ONE_CLICK } from "@/lib/connect-agent";
import { CopyButton } from "../connect/CopyButton";
import { DayWord } from "./DayWord";
import { DotField } from "./DotField";
import { HeroLogo } from "./HeroLogo";
import { HeroSearch } from "./HeroSearch";
import { SitePicture } from "./SitePicture";
import "./hero.css";
import "./hero-looks.css";
import "./pop.css";

const n = (v: number) => v.toLocaleString("en-US");

/** The company's own site with a white card: what it raised, or the role that it posted. */
type ShownTile = HeroTile & { shot: string | null };

function Tile({ tile, copy }: { tile: ShownTile; copy?: boolean }) {
  return (
    <Link href={tile.kind === "role" ? `/job/${tile.id}` : tile.slug ? `/company/${tile.slug}` : "/raises"} className={`hero-tile hero-tile-${tile.kind}`} tabIndex={copy ? -1 : undefined}>
      <span className="hero-shot"><SitePicture src={tile.shot} name={tile.company} domain={tile.domain} sizes="260px" /></span>
      <span className="hero-card">
        <span className="hero-tile-head"><HeroLogo domain={tile.domain} name={tile.company} size={26} /><span className="hero-tile-name">{tile.company}</span></span>
        {tile.kind === "raise" ? (
          <span className="hero-tile-title"><b>{tile.amount}</b> {tile.round === "raised" ? "raised" : tile.round}{tile.roles ? `, ${n(tile.roles)} roles` : ""}</span>
        ) : (
          <><span className="hero-tile-title">{tile.title}</span><span className="hero-tile-when">Posted <DayWord at={tile.date} served={new Date().getTime()} /></span></>
        )}
        <span className="hero-tile-go">{tile.kind === "role" ? "Open the job post" : tile.slug ? "See the company" : "See the raise"} <i aria-hidden="true">→</i></span>
      </span>
    </Link>
  );
}

/** The two apps that most people have, and that need no other step than one click. The rest is on /connect. */
const HERO_APPS = ONE_CLICK.filter((app) => app.id === "claude" || app.id === "chatgpt");

/** Two columns that move very slowly, the left one up and the right one down. The second copy closes the loop. */
function Drift({ tiles }: { tiles: ShownTile[] }) {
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

export async function HeroSection() {
  let s: OverviewStats | null = null;
  try {
    s = await getOverviewStats(env.DB);
  } catch {
    s = null;
  }
  const checked = s ? formatEt(s.checkedAt) : null;
  const tiles = s?.tiles ?? [];
  const shots = await getShots(env.DB);
  const all = tiles.map((tile) => ({ ...tile, shot: shotUrl(shots, tile.domain) }));
  const pictured = all.filter((tile) => tile.shot);
  // With few pictures, companies without one fill the columns with their name.
  const shown = (pictured.length >= 10 ? pictured : [...pictured, ...all.filter((tile) => !tile.shot)]).slice(0, pictured.length >= 10 ? 18 : 12);
  const fresh = s ? GROUP_ORDER.reduce((sum, group) => sum + s.fresh[group], 0) : 0;

  return (
    <section className={"hero hero-pop"} data-screen="Search">
      <div className="pop-blocks" aria-hidden="true"><i>{s ? <DotField open={s.open} fresh={fresh} /> : null}</i><i /><i>{s ? <WeekBars weeks={s.weeks} /> : null}</i></div>
      <div className="hero-inner">
        <h1 className="a-h1 hero-h1">{s && s.open > 0 ? <>Search {n(s.open)} open roles at {n(s.companies)} funded startups.</> : "Search open roles at funded startups."}</h1>
        <p className="hero-sub">
          Every role is read from its company&rsquo;s careers page.
          {checked ? <> Checked at <span className="a-mono hero-sub-mono">{checked} ET</span>.</> : null}
        </p>
        <SearchBox s={s} />
        <div className="hero-agent">
          <div className="hero-agent-head">
            <h2 className="hero-agent-title">Let your AI agent find your jobs</h2>
            <Link href="/connect">More apps</Link>
          </div>
          <p className="hero-agent-how">Connect in one click, or copy the line into another agent.</p>
          <div className="hero-agent-line">
            <p id="hero-instruction">{AGENT_INSTRUCTION}</p>
            {HERO_APPS.map((app) => <a key={app.id} className="a-btn hero-agent-app" href={app.href} target="_blank" rel="noopener" title={app.what}>{app.action}</a>)}
            <CopyButton text={AGENT_INSTRUCTION} label="Copy the line" done="Copied. Now paste it" targetId="hero-instruction" />
          </div>
        </div>
      </div>
      {shown.length ? <Drift tiles={shown} /> : null}
      {s ? <p className="hero-key">Left: each square is one open role, and the {n(fresh)} white ones were posted in the last 7 days. Right: each bar is one week of new roles.</p> : null}
    </section>
  );
}
