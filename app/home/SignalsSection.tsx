import { env } from "cloudflare:workers";
import { getPeopleHiring, type PeopleHiring } from "@/lib/home/people-hiring";
import { getShots } from "@/lib/home/load-shots";
import { getRaisesBand } from "@/lib/home/raises-band";
import { boardTag, contactLink, deckOrder, signalCompanies, type SignalCompany } from "@/lib/home/signal-cards";
import { SignalsDeck, type DeckItem } from "./SignalsDeck";
import "./signals.css";

/** The whole statement in one line. One post often names many roles, and some name none. */
const statement = (roles: string[], place: string | null, max = 5) => {
  const where = !place ? "" : /^remote$/i.test(place) ? ", remote" : ` in ${place}`;
  if (!roles.length) return `Hiring now${where}, no single role named`;
  const names = roles.length > 1 ? roles.map((role) => role.replace(/ role$/, "")) : roles;
  const named = roles.length > max ? [...names.slice(0, max), `${roles.length - max} more`] : names;
  return `Hiring: ${new Intl.ListFormat("en-US").format(named)}${where}`;
};

export const loadSignals = async () => {
  const [people, band, shots] = await Promise.all([
    getPeopleHiring(env.DB).catch((error): PeopleHiring | null => { console.error("signals failed", error); return null; }),
    getRaisesBand(env.DB),
    getShots(env.DB),
  ]);
  return {
    unposted: signalCompanies(people?.unposted ?? [], true, shots),
    others: signalCompanies(people?.others ?? [], false, shots),
    fresh: band?.fresh ?? { raises: [], count: 0, totalUsd: 0 },
  };
};

const card = (item: SignalCompany): DeckItem => {
  const [person] = item.people;
  return {
    key: item.key, company: item.company, domain: item.domain, shot: item.shot, unposted: item.unposted, tag: boardTag(item), listed: item.listed, says: statement(item.roles, person.place),
    person: person.name, title: person.title, handle: person.handle, date: person.date, iso: person.iso, why: person.why, post: person.url,
    network: person.network, contact: contactLink(person),
  };
};

/** One screen: five signals at a time, and all five change every 5 seconds. */
export async function SignalsSection() {
  const { unposted, others } = await loadSignals();
  const items = deckOrder(unposted, others).map(card);
  if (!items.length) return null;
  const networks = [...new Set(items.map((item) => item.network))].sort().reverse().join(" and ");
  const hidden = items.filter((item) => item.unposted).length;
  return (
    <section className="sn" id="signals" data-screen="Early signals" aria-label="Early signals">
      <SignalsDeck items={items}
        short={`${items.length} ${items.length === 1 ? "company" : "companies"} where a person wrote that they are hiring.${hidden ? ` ${hidden} ${hidden === 1 ? "role is" : "roles are"} not on the job board.` : ""}`}
        summary={`${items.length} ${items.length === 1 ? "company" : "companies"} where a person wrote on ${networks} that they are hiring.${hidden ? ` ${hidden} of them ${hidden === 1 ? "has a role that is" : "have roles that are"} not on the company job board.` : ""}`} />
    </section>
  );
}
