import Link from "next/link";
import { env } from "cloudflare:workers";
import { dayMonth } from "@/lib/home/overview-stats";
import { getPeopleHiring, type PeopleHiring } from "@/lib/home/people-hiring";
import { getRaisesBand, type BandRaise } from "@/lib/home/raises-band";
import { signalCompanies, type SignalCompany } from "@/lib/home/signal-feed";
import { formatAmount } from "@/lib/raises-view";
import type { Look } from "@/lib/look";
import { HeroLogo } from "./HeroLogo";
import "./signals.css";

const REMOVE_URL = "https://github.com/lpbangun/oh-shi/issues/new?title=Remove%20my%20post%20from%20the%20home%20page";
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (roles: string[], max = 3) => roles.length > max ? `${roles.slice(0, max).join(", ")} and ${roles.length - max} more` : roles.join(", ");

/** The large first card needs a real job title and a picture: "Product role" alone says too little. */
const leadFirst = (items: SignalCompany[]) => {
  const lead = items.find((item) => item.shot && item.roles.some((role) => / /.test(role) && !/ role$/.test(role)));
  return lead ? [lead, ...items.filter((item) => item !== lead)] : items;
};

export const loadSignals = async () => {
  const [people, band] = await Promise.all([
    getPeopleHiring(env.DB).catch((error): PeopleHiring | null => { console.error("signals failed", error); return null; }),
    getRaisesBand(env.DB),
  ]);
  return {
    total: people?.total ?? 0, days: people?.windowDays ?? 14,
    unposted: leadFirst(signalCompanies(people?.unposted ?? [], true)), // A company with a known site shows its logo, so it comes before one without.
    others: signalCompanies(people?.others ?? [], false).sort((a, b) => Number(Boolean(b.domain)) - Number(Boolean(a.domain)) || Number(b.roles.length > 0) - Number(a.roles.length > 0)),
    fresh: band?.fresh ?? { raises: [], count: 0, totalUsd: 0 },
  };
};

function Proof({ item }: { item: SignalCompany }) {
  return (
    <>
      {item.people.map((person) => (
        <a key={person.id} className="sn-proof" href={person.url} target="_blank" rel="noreferrer" aria-label={`Open the post by ${person.name} at ${item.company}`}>
          <span><b>{person.name}</b>{person.title ? `, ${person.title}` : ""}</span>
          <span className="sn-open">Open the post, <time dateTime={person.iso}>{person.date}</time></span>
        </a>
      ))}
    </>
  );
}

function Tile({ item }: { item: SignalCompany }) {
  return (
    <li className="sn-tile">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {item.shot ? <img className="sn-shot" src={item.shot} alt="" width={960} height={600} loading="lazy" decoding="async" /> : <span className="sn-shot sn-noshot" aria-hidden="true">{item.company}</span>}
      <div className="sn-tile-body">
        <p className="sn-co"><HeroLogo domain={item.domain} name={item.company} size={26} />{item.company}</p>
        <p className="sn-role">{list(item.roles)}</p>
        <Proof item={item} />
      </div>
    </li>
  );
}

/** The role first and large, then who said it. */
function Row({ item }: { item: SignalCompany }) {
  return (
    <li className="sn-row">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {item.shot ? <img src={item.shot} alt="" width={960} height={600} loading="lazy" decoding="async" /> : <span className="sn-row-none" aria-hidden="true">{item.company}</span>}
      <div>
        <p className="sn-role">{list(item.roles)}</p>
        <p className="sn-co"><HeroLogo domain={item.domain} name={item.company} size={26} />{item.company}</p>
      </div>
      <div><Proof item={item} /></div>
    </li>
  );
}

function Raise({ raise }: { raise: BandRaise }) {
  return (
    <li>
      <Link className="sn-line" href={raise.slug ? `/company/${raise.slug}` : "/raises"}>
        <HeroLogo domain={raise.domain || ""} name={raise.name} size={30} />
        <span className="sn-line-main"><b>{raise.name}</b><span>{raise.roundLabel}, {dayMonth(raise.announcedOn)}</span></span>
        <span className="sn-money">{formatAmount(raise.amountUsd || 0)}</span>
      </Link>
    </li>
  );
}

/** Directly below the hero: the signals fill the screen, first the roles that no job board shows. */
export async function SignalsSection({ look }: { look: Look }) {
  const { unposted, others, fresh, total } = await loadSignals();
  if (!unposted.length && !others.length && !fresh.raises.length) return null;
  const count = unposted.reduce((sum, item) => sum + item.roles.length, 0);
  return (
    <section className={`sn sn-${look}`} id="signals" aria-labelledby="sn-title">
      <header className="sn-top"><div className="a-wrap sn-head">
          <h2 className="a-h2 sn-title" id="sn-title">
            {count ? `${plural(count, "role")} that the company job boards do not show` : total ? `${plural(total, "person", "people")} said they are hiring` : "Companies that just raised"}
          </h2>
          <p className="sn-lede">A founder or an employee wrote that they are hiring. We checked the job board of the company and did not find these roles. Open the post and write to the person.</p>
      </div></header>
      <div className="a-wrap sn-body">
            {unposted.length ? look === "pop"
              ? <ul className="sn-grid">{unposted.slice(0, 5).map((item) => <Tile key={item.key} item={item} />)}</ul>
              : <ul className="sn-rows">{unposted.slice(0, 6).map((item) => <Row key={item.key} item={item} />)}</ul> : null}
            <div className="sn-cols">
              <div>
                <h3 className="sn-sub">Also hiring</h3>
                <ul className="sn-lines sn-two">
                  {others.slice(0, 12).map((item) => (
                    <li key={item.key}>
                      <a className="sn-line" href={item.people[0].url} target="_blank" rel="noreferrer" aria-label={`Open the post by ${item.people[0].name} at ${item.company}`}>
                        <HeroLogo domain={item.domain} name={item.company} size={30} />
                        <span className="sn-line-main"><b>{item.company}</b><span>{list(item.roles, 1) || item.people[0].name}</span></span>
                        <time dateTime={item.people[0].iso}>{item.people[0].date}</time>
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="sn-raises">
                <h3 className="sn-sub sn-sub-raise">Raised in the last 14 days</h3>
                <ul className="sn-lines">{fresh.raises.slice(0, 6).map((raise) => <Raise key={raise.id} raise={raise} />)}</ul>
                <Link className="sn-all" href="/raises">See every raise</Link>
              </div>
            </div>
        <p className="sn-foot">From public posts by a fixed list of founders and operators. <a href={REMOVE_URL} target="_blank" rel="noreferrer">Remove my post</a></p>
      </div>
    </section>
  );
}
