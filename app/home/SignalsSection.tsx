import Link from "next/link";
import { env } from "cloudflare:workers";
import { dayMonth } from "@/lib/home/overview-stats";
import { getPeopleHiring, type PeopleHiring } from "@/lib/home/people-hiring";
import { getRaisesBand, type BandRaise } from "@/lib/home/raises-band";
import { signalCompanies, type SignalCompany } from "@/lib/home/signal-feed";
import { formatAmount } from "@/lib/raises-view";
import type { Look } from "@/lib/look";
import { HeroLogo } from "./HeroLogo";
import { Hint } from "./Hint";
import "./signals.css";
import "./cards.css";

const REMOVE_URL = "https://github.com/lpbangun/oh-shi/issues/new?title=Remove%20my%20post%20from%20the%20home%20page";
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const list = (roles: string[], max = 3) => roles.length > max ? `${roles.slice(0, max).join(", ")} and ${roles.length - max} more` : roles.join(", ");

/** The newest statement gets the large card. A card that large needs a picture. */
const leadFirst = (items: SignalCompany[]) => {
  const newest = [...items].sort((a, b) => b.people[0].iso.localeCompare(a.people[0].iso));
  const lead = newest.find((item) => item.shot);
  return lead ? [lead, ...newest.filter((item) => item !== lead)] : newest;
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

/** The post as it reads on X, small: who wrote it and its first words, never words of ours. */
function Post({ item }: { item: SignalCompany }) {
  const [person] = item.people;
  return (
    <span className="sg-post">
      <span className="sg-post-head"><b>{person.name}</b><span>@{person.handle}</span>
        <svg viewBox="0 0 24 24" width="17" height="17" aria-label="on X" role="img"><path d="M18.2 2.3h3.3l-7.2 8.2 8.5 11.2h-6.7l-5.2-6.8-6 6.8H1.7l7.7-8.8L1.3 2.3h6.8l4.7 6.2zm-1.1 17.5h1.8L7 4.1H5.1z" /></svg>
      </span>
      {person.excerpt ? <span className="sg-words">{person.excerpt}</span> : null}
    </span>
  );
}

/** The whole card opens the post. Point at it, and the picture blurs behind the words of the post. */
function Card({ item }: { item: SignalCompany }) {
  const [person] = item.people;
  return (
    <li className="sg-card">
      <a href={person.url} target="_blank" rel="noreferrer">
        <span className="sg-pic">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {item.shot ? <img src={item.shot} alt="" width={1600} height={1000} loading="lazy" decoding="async" /> : <span className="sg-none" aria-hidden="true">{item.company}</span>}
          <Post item={item} />
        </span>
        <span className="sg-body">
          <span className="sg-co"><HeroLogo domain={item.domain} name={item.company} size={26} />{item.company}</span>
          <strong className="sg-role">{list(item.roles)}</strong>
          <span className="sg-by"><span>{person.name}{person.title ? `, ${person.title}` : ""}</span><span className="sg-open">Read the post, <time dateTime={person.iso}>{person.date}</time></span></span>
        </span>
      </a>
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

/** Early signals fill one screen. The people whose roles are on a job board, and the raises, come after them. */
export async function SignalsSection({ look }: { look: Look }) {
  const { unposted, others, fresh, total } = await loadSignals();
  if (!unposted.length && !others.length && !fresh.raises.length) return null;
  const cards = unposted.slice(0, 5);
  const count = cards.reduce((sum, item) => sum + item.roles.length, 0);
  const more = others.slice(0, 12);
  return (
    <section className={`sn sn-${look}`} id="signals" aria-label="Early signals">
      {cards.length ? (
        <div className="hold"><div className="sg">
          <header className="a-wrap sg-head">
            <h2 className="a-h2">Early signals <Hint label="What is an early signal?">A founder or an employee wrote on X that they are hiring for this role. When we checked, the role was not on the job board of the company. Open a card to read the post and write to the person.</Hint></h2>
            <p>{plural(count, "role")} at {plural(cards.length, "company", "companies")} that {count === 1 ? "is" : "are"} not on the company job board.</p>
          </header>
          <ul className={`a-wrap sg-grid sg-${cards.length}`}>{cards.map((item) => <Card key={item.key} item={item} />)}</ul>
        </div></div>
      ) : null}
      <div className="a-wrap sn-body">
        <div className="sn-cols">
          {more.length ? (
            <div>
              <h3 className="sn-sub">{cards.length ? "More people who say they are hiring" : `${plural(total, "person", "people")} said they are hiring`} <Hint label="How is this different from an early signal?">These roles are also on the job board of the company, or we could not check the board.</Hint></h3>
              <ul className="sn-lines sn-two">
                {more.map((item) => (
                  <li key={item.key}>
                    <a className="sn-line" href={item.people[0].url} target="_blank" rel="noreferrer">
                      <HeroLogo domain={item.domain} name={item.company} size={30} />
                      <span className="sn-line-main"><b>{item.company}</b><span>{list(item.roles, 1) || "Role not named"}, post by {item.people[0].name}</span></span>
                      <time dateTime={item.people[0].iso}>{item.people[0].date}</time>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {look === "pop" ? null : (
            <div className="sn-raises">
              <h3 className="sn-sub sn-sub-raise">Raised in the last 14 days</h3>
              <ul className="sn-lines">{fresh.raises.slice(0, 6).map((raise) => <Raise key={raise.id} raise={raise} />)}</ul>
              <Link className="sn-all" href="/raises">See every raise</Link>
            </div>
          )}
        </div>
        <p className="sn-foot">From public posts by a fixed list of founders and operators. <a href={REMOVE_URL} target="_blank" rel="noreferrer">Remove my post</a></p>
      </div>
    </section>
  );
}
