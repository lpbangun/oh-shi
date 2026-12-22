import Link from "next/link";
import { formatAmount } from "@/lib/raises-view";
import { dayMonth } from "@/lib/home/overview-stats";
import type { PeopleHiring } from "@/lib/home/people-hiring";
import type { HiringStatement } from "@/lib/people/store";
import { HeroLogo } from "./HeroLogo";
import { PeopleMore } from "./PeopleMore";
import "./people.css";

const n = (value: number) => value.toLocaleString("en-US");
const VISIBLE = 10;
const ASK: Record<string, string> = { dm: "Asks for a DM", email: "Asks for an email", form: "Links to a form or page", comment: "Asks for a comment" };
const REMOVE_URL = "https://github.com/lpbangun/oh-shi/issues/new?title=Remove%20my%20post%20from%20the%20home%20page";

function Board({ row }: { row: HiringStatement }) {
  if (row.boardStatus === "unposted") {
    const some = row.unpostedRoles.length < row.roles.length;
    return (
      <>
        <span className="a-pill a-pill-dark">Unposted</span>
        {some ? <span className="pp-board-note">{row.unpostedRoles.join(", ")}</span> : null}
      </>
    );
  }
  if (row.boardStatus === "unknown") return <span className="pp-board-note">Job board not found</span>;
  const label = row.boardRoleCount ? `${n(row.boardRoleCount)} ${row.boardRoleCount === 1 ? "role" : "roles"} on job board` : "On job board";
  return row.boardUrl
    ? <a className="pp-board-link" href={row.boardUrl} target="_blank" rel="noreferrer">{label}</a>
    : <span className="pp-board-note">{label}</span>;
}

function PersonRow({ row }: { row: HiringStatement }) {
  const roles = row.roles.join(", ");
  return (
    <li className="pp-row">
      <HeroLogo domain={row.companyDomain || ""} name={row.companyName} size={36} />
      <div className="pp-who">
        <div className="pp-name">{row.personName}</div>
        <div className="pp-sub">{row.personTitle ? `${row.personTitle}, ` : ""}{row.companyName}</div>
      </div>
      <div className="pp-role">
        <div className={roles ? "pp-role-name" : "pp-role-name is-open"}>{roles || "No role named"}</div>
        {row.contact ? <div className="pp-sub">{ASK[row.contact]}</div> : null}
      </div>
      <div className="pp-board"><Board row={row} /></div>
      <time className="pp-date a-mono" dateTime={row.postedAt}>{dayMonth(row.postedAt)}</time>
      <a className="a-btn a-btn-ghost pp-open" href={row.url} target="_blank" rel="noreferrer"
        aria-label={`Open the post by ${row.personName} at ${row.companyName}`}>Open post</a>
    </li>
  );
}

function Group({ id, title, note, children }: { id: string; title: string; note: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className="pp-group"><h2 className="pp-group-title" id={id}>{title}</h2><p className="pp-group-note">{note}</p></div>
      <ul className="pp-list">{children}</ul>
    </section>
  );
}

export function PeopleHiringList({ people }: { people: PeopleHiring }) {
  const { unposted, others, raises } = people;
  const first = others.slice(0, Math.max(4, VISIBLE - unposted.length));
  const rest = others.slice(first.length);
  return (
    <div className="pp-card" id="people">
      {unposted.length ? (
        <Group id="pp-unposted" title="Unposted roles" note="We read the company's job board and did not find the role there.">
          {unposted.map((row) => <PersonRow key={row.id} row={row} />)}
        </Group>
      ) : null}
      {others.length ? (
        <Group id="pp-others" title={unposted.length ? "More people hiring" : "People hiring"} note="The role can be on a job board too. You can still write to the person.">
          {first.map((row) => <PersonRow key={row.id} row={row} />)}
          {rest.length ? <PeopleMore count={rest.length}>{rest.map((row) => <PersonRow key={row.id} row={row} />)}</PeopleMore> : null}
        </Group>
      ) : null}
      {raises.length ? (
        <Group id="pp-raises" title="Raised in the last 30 days, with open roles" note="Nobody named a role here. New money often comes before new jobs.">
          {raises.map((raise) => (
            <li className="pp-row" key={raise.id}>
              <HeroLogo domain={raise.domain || ""} name={raise.name} size={36} />
              <div className="pp-who">
                <div className="pp-name">{raise.name}</div>
                <div className="pp-sub">{raise.amountUsd ? `${formatAmount(raise.amountUsd)} ` : ""}{raise.roundLabel}</div>
              </div>
              <div className="pp-role"><div className="pp-role-name">{n(raise.openRoles)} open {raise.openRoles === 1 ? "role" : "roles"}</div></div>
              <div className="pp-board" />
              <time className="pp-date a-mono" dateTime={raise.announcedOn}>{dayMonth(raise.announcedOn)}</time>
              <Link className="a-btn a-btn-ghost pp-open" href={raise.slug ? `/company/${raise.slug}` : "/raises"} aria-label={`See roles at ${raise.name}`}>See roles</Link>
            </li>
          ))}
        </Group>
      ) : null}
      <p className="pp-foot">
        Public posts from the last {people.windowDays} days. We read a fixed list of founders and operators, so this is not everyone.{" "}
        <a href={REMOVE_URL} target="_blank" rel="noreferrer">Ask us to remove your post</a>
      </p>
    </div>
  );
}
