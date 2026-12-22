import Link from "next/link";
import { dayMonth } from "@/lib/home/overview-stats";
import type { PeopleHiring } from "@/lib/home/people-hiring";
import { byCompany } from "@/lib/home/people-hiring-pick";
import { formatAmount } from "@/lib/raises-view";
import type { HiringStatement } from "@/lib/people/store";
import { HeroLogo } from "./HeroLogo";
import { PeopleMore } from "./PeopleMore";

const UNPOSTED = 3;
const OTHERS = 4;
const REMOVE_URL = "https://github.com/lpbangun/oh-shi/issues/new?title=Remove%20my%20post%20from%20the%20home%20page";

/** One company; several people from it share the item. */
function Item({ rows, unposted }: { rows: HiringStatement[]; unposted?: boolean }) {
  const [first] = rows;
  const roles = [...new Set(rows.flatMap((row) => (unposted ? row.unpostedRoles : row.roles)))];
  return (
    <li className="sg-item">
      <HeroLogo domain={first.companyDomain || ""} name={first.companyName} size={30} />
      <div className="sg-body">
        <p className="sg-role">{roles.slice(0, 3).join(", ") || "Hiring, no role named"}{roles.length > 3 ? ` and ${roles.length - 3} more` : ""}</p>
        <p className="sg-co">{first.companyName}</p>
        {rows.map((row) => (
          <a key={row.id} className="sg-who" href={row.url} target="_blank" rel="noreferrer" aria-label={`Open the post by ${row.personName} at ${row.companyName}`}>
            <span>{row.personName}</span><time className="a-mono" dateTime={row.postedAt}>{dayMonth(row.postedAt)}</time>
          </a>
        ))}
      </div>
    </li>
  );
}

function Group({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section aria-labelledby={id}><h3 className="sg-group" id={id}>{title}</h3><ul className="sg-list">{children}</ul></section>;
}

/** The narrow column: people who said they are hiring, first the roles that no job board shows. */
export function Signals({ people }: { people: PeopleHiring }) {
  const unposted = byCompany(people.unposted);
  const others = byCompany(people.others);
  const rest = [
    ...unposted.slice(UNPOSTED).map((rows) => <Item key={rows[0].id} rows={rows} unposted />),
    ...others.slice(OTHERS).map((rows) => <Item key={rows[0].id} rows={rows} />),
  ];
  return (
    <aside className="sg" id="signals" aria-labelledby="sg-title">
      <h2 className="a-h3" id="sg-title">Signals</h2>
      {people.total ? <p className="sg-note">{people.total} {people.total === 1 ? "person" : "people"} said they are hiring in the last {people.windowDays} days. Write to them.</p> : null}
      {unposted.length ? (
        <Group id="sg-unposted" title="Not on the job board">{unposted.slice(0, UNPOSTED).map((rows) => <Item key={rows[0].id} rows={rows} unposted />)}</Group>
      ) : null}
      {others.length ? (
        <Group id="sg-others" title={unposted.length ? "Also hiring" : "People hiring"}>{others.slice(0, OTHERS).map((rows) => <Item key={rows[0].id} rows={rows} />)}</Group>
      ) : null}
      {people.raises.length ? (
        <Group id="sg-raises" title="Raised in the last 30 days">
          {people.raises.slice(0, OTHERS).map((raise) => (
            <li className="sg-item" key={raise.id}>
              <HeroLogo domain={raise.domain || ""} name={raise.name} size={30} />
              <div className="sg-body">
                <p className="sg-role">{raise.amountUsd ? `${formatAmount(raise.amountUsd)} ` : ""}{raise.roundLabel}</p>
                <Link className="sg-who" href={raise.slug ? `/company/${raise.slug}` : "/raises"}>
                  <span>{raise.name}, {raise.openRoles} open {raise.openRoles === 1 ? "role" : "roles"}</span><time className="a-mono" dateTime={raise.announcedOn}>{dayMonth(raise.announcedOn)}</time>
                </Link>
              </div>
            </li>
          ))}
        </Group>
      ) : null}
      {rest.length ? <ul className="sg-list sg-rest"><PeopleMore count={rest.length}>{rest}</PeopleMore></ul> : null}
      <p className="sg-foot">From public posts by a fixed list of founders and operators. <a href={REMOVE_URL} target="_blank" rel="noreferrer">Remove my post</a></p>
    </aside>
  );
}
