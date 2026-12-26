/** Shapes the people-hiring statements for the cards of the signals section. No database here. */
import type { ContactAsk, HiringStatement } from "../people/store";
import { dayMonth } from "./day-month";
import { byCompany } from "./people-hiring-pick";
import { shotUrl, type Shots } from "./site-shots";

export type SignalCompany = {
  key: string; company: string; domain: string; shot: string | null; unposted: boolean;
  /** All roles that the posts name; the ones that no job board shows come first. */
  roles: string[]; hidden: number;
  /** The posting of a listed role, or the board that shows it. Null when we could not check, or when no post names a role. */
  listed: string | null;
  people: Array<{ id: string; name: string; title: string; url: string; date: string; iso: string; /** Facts that make this person a good contact. */ why: string; contact: ContactAsk | null; handle: string; place: string | null; network: "X" | "LinkedIn" }>;
};

/** The one clear thing to do on a card. It says only what the link really opens. */
export function contactLink(person: SignalCompany["people"][number]) {
  const first = person.name.split(" ")[0];
  if (person.contact === "email") return { text: `Email ${first}`, where: " from the post", href: person.url };
  if (person.contact === "form") return { text: "Apply", where: " from the post", href: person.url };
  // On LinkedIn, a request to connect with a short note is the usual first step.
  if (person.network === "LinkedIn") return { text: `Connect with ${first}`, where: " on LinkedIn", href: `https://www.linkedin.com/${person.handle}` };
  return person.contact === "dm" ? { text: `Message ${first}`, where: " on X", href: `https://x.com/${person.handle}` } : { text: `Reply to ${first}`, where: " on X", href: person.url };
}

/** The facts from the post that support writing to this person. It never says that they will answer. */
const whyThem = (row: HiringStatement) => [
  row.poster === "manager" ? "Runs the team" : row.poster === "founder" && !/founder|\bceo\b/i.test(row.personTitle || "") ? "Founder" : "",
  row.contact === "dm" ? "Asks for messages" : row.contact === "email" ? "Asks for emails" : row.contact === "comment" ? "Asks for comments" : "",
].filter(Boolean).join(". ");

/** What a card says about the job board. "Not checked" is never shown as "not listed". */
export function boardTag(item: Pick<SignalCompany, "unposted" | "hidden" | "roles" | "listed">) {
  if (item.unposted) return item.hidden < item.roles.length ? `${item.hidden} of ${item.roles.length} not on the job board` : "Not on the job board";
  return item.listed ? "Also listed" : "Not checked";
}

/** The order of the deck: roles that no job board shows, then named roles, then general statements. Inside each part the rows keep the order of pickStatements. */
export function deckOrder(unposted: SignalCompany[], others: SignalCompany[]) {
  const rank = (item: SignalCompany) => (item.unposted ? 0 : item.roles.length ? 1 : 2);
  return [...unposted, ...others].sort((a, b) => rank(a) - rank(b));
}

/** "Product" alone does not read as a job. */
const roleName = (role: string) => (/^(product|design|engineering|marketing|sales|content|operations|growth)$/i.test(role) ? `${role} role` : role);

export function signalCompanies(rows: HiringStatement[], unposted: boolean, shots: Shots = new Set()): SignalCompany[] {
  return byCompany(rows).map((group) => {
    const hidden = unposted ? [...new Set(group.flatMap((row) => row.unpostedRoles))] : [];
    return {
    key: group[0].id, company: group[0].companyName, domain: group[0].companyDomain || "", shot: shotUrl(shots, group[0].companyDomain), unposted,
    roles: [...new Set([...hidden, ...group.flatMap((row) => row.roles)])].map(roleName), hidden: hidden.length,
    listed: unposted ? null : group.find((row) => row.boardStatus === "posted" && row.boardUrl && row.roles.length)?.boardUrl ?? null,
    people: group.map((row) => ({
      id: row.id, name: row.personName, title: row.personTitle || "", url: row.url, date: dayMonth(row.postedAt), iso: row.postedAt, why: whyThem(row), contact: row.contact,
      handle: row.personHandle, place: row.place ?? null, network: row.url.includes("linkedin.com") ? "LinkedIn" as const : "X" as const,
    })),
    };
  });
}
