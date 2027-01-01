import { pageMeta } from "@/lib/page-meta";
import Link from "@/app/components/SiteLink";
import type { ReactNode } from "react";
import { GONE_ACCEPT_AFTER_MS, HOLD_ACCEPT_AFTER_MS, HOLD_MIN_READS, MISS_CONFIRM_GAP_MS, STRUCTURED_MISS_CONFIRM_GAP_MS } from "@/lib/canonical-refresh-store";
import { providerLabel } from "@/lib/home/company-page";
import { getLookOut } from "@/lib/home/look-out";
import { PLACES_MIN } from "@/lib/home/look-out-lists";
import { BOARD_MIN_ROLES, BOARD_SAME_DATE_SHARE, MAX_AGE_DAYS, getLongOpenData, pct, shortDate } from "@/lib/home/long-open";
import { getMethodsData, getNextRoleScore, getRaiseMethodsData } from "@/lib/home/methods";
import { MASS_DELETION_GUARD } from "@/lib/ingestion-core";
import { POST_DAYS } from "@/lib/people/store";
import { MIN_CASES_TO_CHANGE } from "@/lib/radar/next-roles";
import { CHANGE_HOT_WINDOW_DAYS, CHECK_TIERS, NEW_BOARD_HOT_WINDOW_DAYS, RAISE_HOT_WINDOW_DAYS } from "@/lib/refresh-schedule";
import { GitHubLink } from "@/app/components/GitHubLink";
import { REPO_URL, SHOW_GITHUB_LOGO, WIKI_URL } from "@/lib/open-source";
import { CheckRhythm, CloseRule, Path, ScoreParts } from "./Diagrams";
import "./methods.css";

export const dynamic = "force-dynamic";

export const metadata = pageMeta({
  title: "How it works",
  description: "Where OH SHI gets its startup jobs and funding rounds, how it counts them, how old the data is, and what is missing.",
  path: "/how-it-works",
});

const nf = new Intl.NumberFormat("en-US");
const HOUR = 3_600_000;
const sourceName = (provider: string) =>
  provider === "structured" ? "Company websites" : providerLabel(provider);

/**
 * Hand-checked sample. Update all fields together when a new check is done;
 * the page always shows the date, so an old result is never shown as current.
 */
const SAMPLE_CHECK = {
  date: "2026-12-22",
  live: [30, 30],
  country: [49, 49],
  arrangement: [43, 49],
} as const;

const SECTIONS = [
  ["path", "The path of a job"],
  ["jobs", "Where jobs come from"],
  ["freshness", "How often we check"],
  ["open", "When a job is open or closed"],
  ["counts", "How we count"],
  ["signals", "Where early signals come from"],
  ["raises", "Where raises come from"],
  ["scores", "Scores and estimates"],
  ["next-roles", "Most probable next types of role"],
  ["gaps", "What is missing"],
  ["check", "Check our work"],
] as const;

function time(iso: string | null) {
  if (!iso || Number.isNaN(Date.parse(iso))) return "No check yet";
  const clock = new Date(iso).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  const day = new Date(iso).toLocaleDateString("en-GB", { timeZone: "America/New_York", day: "numeric", month: "short" });
  return `${day}, ${clock} ET`;
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="hm-section" aria-labelledby={`${id}-title`}>
      <h2 className="a-h3" id={`${id}-title`}>{title}</h2>
      <div className="hm-body">{children}</div>
    </section>
  );
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="hm-facts">
      {rows.map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}
    </dl>
  );
}

function liveScoreText(row: Awaited<ReturnType<typeof getNextRoleScore>>) {
  if (!row) return "No saved forecast is old enough yet. The first check comes 7 days after the forecast.";
  const { days, posted, namedCorrect, commonNamedCorrect } = row.score;
  return `${days} days after the forecast, ${nf.format(posted)} forecasts were for a company that posted a job. The companies posted ${pct(namedCorrect, posted * 3)} of the roles that we named. The 3 most common startup roles got ${pct(commonNamedCorrect, posted * 3)}. Scored on ${shortDate(row.scoredOn)}.`;
}

export default async function HowItWorksPage() {
  const [data, raises, longOpen, liveScore, lookOut] = await Promise.all([
    getMethodsData().catch(() => null),
    getRaiseMethodsData().catch(() => null),
    getLongOpenData().catch(() => null),
    getNextRoleScore().catch(() => null),
    getLookOut().catch(() => null),
  ]);
  const missHours = MISS_CONFIRM_GAP_MS / HOUR;
  const pageMissHours = STRUCTURED_MISS_CONFIRM_GAP_MS / HOUR;

  return (
    <main className="hm-page">
      <div className="a-wrap">
        <header className="ph ph-roles">
          <h1 className="a-h1">How OH SHI works</h1>
          <p className="a-lede">
            We read startup jobs from the pages where companies post them, and we record when each job appears and
            disappears. We do not have every startup or every job. This page shows what we do, how we count, and what
            is missing.
          </p>
        </header>

        {data ? (
          <dl className="hm-strip" data-testid="methods-strip">
            <div><dt>Open jobs</dt><dd className="a-num a-num-m">{nf.format(data.openRoles)}</dd></div>
            <div><dt>Companies with open jobs</dt><dd className="a-num a-num-m">{nf.format(data.companiesHiring)}</dd></div>
            <div><dt>Boards read in the last 24 hours</dt><dd className="a-num a-num-m">{nf.format(data.boardsRead24h)} <small>of {nf.format(data.boards)}</small></dd></div>
            <div><dt>Latest board read</dt><dd className="hm-when">{time(data.lastRead)}</dd></div>
          </dl>
        ) : (
          <p className="hm-strip-empty a-small">Live numbers are not available at the moment. The rules below still apply.</p>
        )}

        <div className="hm-layout">
          <nav className="hm-toc" aria-label="On this page">
            <ul>{SECTIONS.map(([id, label]) => <li key={id}><a href={`#${id}`}>{label}</a></li>)}</ul>
          </nav>

          <div className="hm-content">
            <Section id="path" title="The path of a job">
              <Path label="The path of a job, from the employer to you" steps={[
                { title: "A company posts a job", text: "On its own job board or careers page.", count: data ? `${nf.format(data.boards)} boards that we follow` : undefined },
                { title: "We read the board", text: `Every ${CHECK_TIERS.hot} hours to every ${CHECK_TIERS.dormant / 24} days.`, count: data ? `${nf.format(data.boardsRead24h)} read in the last 24 hours` : undefined },
                { title: "We compare", text: "A new job opens. A job that is gone two times in a row closes." },
                { title: "We add facts", text: "Pay, place and type of work, when the posting states them." },
                { title: "You see it", text: "The same data on the site, in the files and for AI agents. You apply on the company’s page.", count: data ? `${nf.format(data.openRoles)} open jobs` : undefined },
              ]} />
            </Section>

            <Section id="jobs" title="Where jobs come from">
              <p>
                Most startups publish jobs through hiring software such as Ashby, Greenhouse or Lever. We read that
                public job board directly. For some companies we read the careers page on their own website. Each job links to the original posting, and you apply there.
              </p>
              {data?.providers.length ? (
                <table className="hm-table">
                  <caption className="sr-only">Open jobs by where we read them</caption>
                  <thead><tr><th scope="col">Read from</th><th scope="col">Boards</th><th scope="col">Open jobs</th></tr></thead>
                  <tbody>
                    {data.providers.map((row) => (
                      <tr key={row.provider}>
                        <th scope="row">{sourceName(row.provider)}</th>
                        <td>{nf.format(row.boards)}</td>
                        <td>{nf.format(row.roles)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              <p>
                We find companies in funding news, in Wikidata, and in open lists of public job boards. We then look for
                each company&apos;s job board. Some company names came from an unofficial copy of Y Combinator&apos;s
                company directory in the past. We no longer read it. Social posts and job listings on other sites, which we get through
                outside data services, can give us a hint that a company is hiring. We never count a hint as an open job.
              </p>
            </Section>

            <Section id="freshness" title="How often we check">
              <p>Each board has its own schedule. Active companies get more checks. Times vary by up to 15%.</p>
              <CheckRhythm />
              <Facts rows={[
                [`About every ${CHECK_TIERS.hot} hours`, `The company raised money in the last ${RAISE_HOT_WINDOW_DAYS} days, its board changed in the last ${CHANGE_HOT_WINDOW_DAYS} days, or we found the board in the last ${NEW_BOARD_HOT_WINDOW_DAYS} days`],
                [`About every ${CHECK_TIERS.normal} hours`, "The board changed in the last 30 days"],
                [`About every ${CHECK_TIERS.quiet} hours`, "The board has been quiet for more than 30 days"],
                [`About every ${CHECK_TIERS.dormant / 24} days`, "The board has not changed for 90 days, or it has been empty for 30 days"],
              ]} />
              <p>
                If a check fails, we keep the last good result and try again later.
                {data ? ` The latest check failed on ${nf.format(data.boardsFailing)} of ${nf.format(data.boards)} boards.` : ""}
                {" "}So a job can close a few hours, or sometimes days, before we show it as closed.
              </p>
            </Section>

            <Section id="open" title="When a job is open or closed">
              <CloseRule gapHours={missHours} />
              <Facts rows={[
                ["Open", "The job was on the company’s board the last time we read it successfully."],
                ["Closed", `The job was missing from two successful checks in a row, at least ${missHours} hours apart. For careers pages on a company’s own website, the gap is ${pageMissHours} hours. One bad read never closes a job.`],
                ["Many jobs gone at once", `If a board with ${MASS_DELETION_GUARD.minimumExistingOpen} or more jobs loses more than half of them at once, and at least ${MASS_DELETION_GUARD.minimumMissing}, we wait. We close those jobs only after ${HOLD_MIN_READS} or more checks over ${HOLD_ACCEPT_AFTER_MS / HOUR / 24} days all miss them. Until then, they stay listed as open.`],
                ["The board is gone", `If the job board says that it no longer exists, or that the account is expired, suspended or unknown, we wait ${GONE_ACCEPT_AFTER_MS / HOUR / 24} days before we close its jobs.`],
              ]} />
              <p>
                Open means the posting is still up. It does not prove that the company is interviewing now.
              </p>
            </Section>

            <Section id="counts" title="How we count">
              <Facts rows={[
                ["One job", "One posting on a company’s board. If a company posts the same job for three cities as three postings, we count three."],
                ["Location", "We keep jobs in the United States or Canada, and remote jobs that do not name another country."],
                ["Listing age", <>Days since the publish date on the board. If the board gives no date, we use the day we first saw the job{data ? ` (${nf.format(data.noPublishDate)} open jobs)` : ""}. If a company deletes a job and posts it again, the age can start again from zero.</>],
                ["Newer dates", "Some jobs show a newer date while they stay open. When we have an earlier date for the same job, the job page shows both. Hiring software can change a date by itself, so a newer date does not show what the company wanted. “What to Look Out For” on the home page counts a job as older than the date it shows when the difference is 30 days or more. We leave out days when a company changed 5 or more old jobs, because that is often a change in its software."],
                ["Jobs posted more than once", "The same company, job title, place and job board, with two or more posts in the last 90 days, and at least one open now. Each post has its own number and date on the company’s job board. Posts that the company took down count too. The company can need several people, or its hiring software can post a job again, so this is a count and not a complaint."],
                ["One role in many places", `The same company, job board and job title, open now, with posts in ${PLACES_MIN} or more different places. Each row is one role. A company can hire one person in each place, or one person for all of them, so this is a count and not a complaint.`],
                ["What a count can mean", "Take these counts with a grain of salt. Many posts for one role can mean that the company needs many people for it, that people leave the role frequently, or that the role is hard to fill. A company can also keep jobs posted to look like it grows, for example before it raises money, while its team does not grow. A count cannot tell you which one it is. Posts in many places are a weaker sign than repeats in one place, because each place can be a real opening."],
                ["Companies we name", <>&ldquo;What to Look Out For&rdquo; lists every job behind its four numbers. It names a company only when its own web address is in its job posts, or when we read the posts and found that the board is its own. This helps us to avoid a board that belongs to another company. We leave out recruiters, talent pools, jobs with a date more than {Math.floor(MAX_AGE_DAYS / 365)} years old, boards where most jobs share one date, and boards that we did not read in the last two days. {lookOut ? `In the last count we checked ${nf.format(lookOut.checked)} open jobs with a usable date. We found ${nf.format(lookOut.found.again)} jobs that were posted more than once and show ${nf.format(lookOut.lists.again.length)}. We found ${nf.format(lookOut.found.places)} roles that are posted in many places and show ${nf.format(lookOut.lists.places.length)}. We found ${nf.format(lookOut.found.year)} jobs from more than a year ago and show ${nf.format(lookOut.lists.year.length)}. We found ${nf.format(lookOut.found.older)} jobs that are older than their date and show ${nf.format(lookOut.lists.older.length)}. We do not show the others, because we could not prove that the board belongs to the company, or because the company posts jobs for others. ` : ""}If we have it wrong, <Link href="/removal">tell us</Link>: we take the company out first, and then we check.</>],
                ["Long-open jobs", <>Jobs listed for more than 90 days{longOpen?.total ? `: now ${pct(longOpen.over90, longOpen.total)} of the ${nf.format(longOpen.total)} jobs with a date we can use` : ""}. We leave out dates in the future or more than {Math.floor(MAX_AGE_DAYS / 365)} years old, and boards with {BOARD_MIN_ROLES} or more jobs where at least {BOARD_SAME_DATE_SHARE * 100}% share one date. A long-open job is not proof of a problem: the company may always hire for the role, have several openings, or find it hard to fill. Ask if the role is still open before you spend time on it.</>],
                ["Job type", <>We sort jobs into Engineering, GTM (sales and marketing), Product, Operations, Data and research, and People operations, using words in the title and department. {data ? `${pct(data.otherFamily, data.openRoles)} do not fit and go to Other.` : "The rest go to Other."}</>],
                ["Industry", "We use the industry that a source gives, and clear words in the company’s name and description. For the other companies, an AI model picks an industry from their job postings. It can be wrong. When the postings do not say what the company makes, the industry stays “Not classified”."],
                ["Search in your own words", "The search first uses fixed rules. When you type three words or more on the Open jobs page, an AI model also compares the jobs it found with your words, and hides the ones that do not fit. It can hide a job that does fit, so you can always show them again. For this check, we send your search words and the public job facts to an outside AI service, and nothing else about you. When the check is not available, you see the full list."],
                ["Remote, hybrid or on-site", <>We use the board&apos;s own label first, then the text of the posting. If a posting names a place but says nothing about remote work, we show &ldquo;On-site (inferred)&rdquo;. That is our guess{data ? `, and it applies to ${nf.format(data.inferredOnSite)} open jobs` : ""}.</>],
              ]} />
            </Section>

            <Section id="signals" title="Where early signals come from">
              <p>
                An early signal is a public social post in which a person writes that their own company is hiring. We find
                these posts through outside search services. An AI model reads each post and its author&apos;s public
                profile text, to see if the post is about a job at the author&apos;s own company. It can be wrong.
              </p>
              <Path label="The path of an early signal" steps={[
                { title: "A public post", text: "A person writes that their own company is hiring." },
                { title: "We check the writer", text: "We look for founders and the manager of the job. We leave out recruiters and shared posts." },
                { title: "We check the job board", text: "Is the job listed there? We say “Not on the job board” only when we read the whole board and did not find the job." },
                { title: "Early signal", text: "The facts and a link to the post. It is a hint, not a verified job." },
                { title: `After ${POST_DAYS} days`, text: "We delete the name, the title and the links from the signal." },
              ]} />
              <Facts rows={[
                ["What we show", "The person’s name, job title and company, and the roles, in our own words. We link to the post, so that you can read it and write to the person. We do not guess who a hiring manager is."],
                ["How long", `We show a post for ${POST_DAYS} days. Then we delete the name, the title and the links from it. We keep a list of accounts that write about hiring for longer. That list is not public, and we use it only to find new posts.`],
                ["What it does not prove", "A post is not a job on the company’s own board. We do not count it as an open job, and the role can be filled before you write."],
                ["If a post is yours", <>You can <Link className="a-link hm-inline" href="/removal">ask us to remove it</Link>. You do not have to give a reason. The <Link className="a-link hm-inline" href="/privacy">privacy page</Link> says what we keep.</>],
              ]} />
            </Section>

            <Section id="raises" title="Where raises come from">
              <p>
                Almost all raises come from two kinds of public source: funding news, and Form D filings, which are notices
                that US companies send to the SEC when they sell shares privately. A few come from public social posts or
                funding lists. We list a raise only when we can link to a public source that is not a person&apos;s post.
              </p>
              <Path label="The path of a raise" steps={[
                { title: "A public source", text: "Funding news, or a filing at the SEC." },
                { title: "We read the facts", text: "Company, amount, date and round." },
                { title: "A second check", text: "We remove items that do not look like a startup raise." },
                { title: "We look for the company", text: "Its website, and then its job board." },
                { title: "You see it", text: "The raise with its source, and the open jobs when we found the board.", count: raises?.last90 ? `${nf.format(raises.last90)} raises in the last 90 days` : undefined },
              ]} />
              {raises?.last90 ? (
                <Facts rows={[
                  ["Last 90 days", `${nf.format(raises.last90)} raises: ${nf.format(raises.news90)} from news and ${nf.format(raises.filings90)} from filings. ${nf.format(raises.last30)} are from the last 30 days.`],
                  ["Second source", `${nf.format(raises.confirmed90)} are confirmed by a second source. The others have one source so far.`],
                  ["Estimated round", `A filing gives an amount but not a round name. For ${nf.format(raises.estimatedRound90)} raises we estimate the round from the amount, so “Seed” or “Series A” can be wrong.`],
                  ["Country not stated", `${nf.format(raises.unknownCountry90)} raises have no country in the source. Some of these companies can be outside the US and Canada.`],
                  ["Jobs we can show", `${nf.format(raises.withJobs90)} of these raises are matched to a company with open jobs on OH SHI.`],
                ]} />
              ) : null}
              <p>
                An AI model reads news headlines to pick out the company, amount and round. A second AI check removes
                items that do not look like a startup raise, such as investment funds or debt. Both checks can make mistakes, so open
                the source before you rely on a number.
              </p>
            </Section>

            <Section id="scores" title="Scores and estimates">
              <p>These are our own calculations. They are not facts from the company. Each score is a sum of parts, and the number is the most that a part can add.</p>
              <ScoreParts name="Hiring signal" parts={[["Open jobs", 30], ["Opened minus closed in 90 days", 30], ["Funding stage and date", 25], ["Fresh check", 15]]} />
              <ScoreParts name="Evidence confidence" parts={[["Recent checks", 40], ["Company’s own board", 30], ["Complete record", 20], ["Second source", 10]]} />
              <ScoreParts name="Posting health (higher = older postings)" parts={[["Open more than 90 days", 35], ["Many openings, team not growing", 25], ["Closed and posted again", 20], ["Open more than 60 days", 10], ["No new jobs", 10]]} />
              <Facts rows={[
                ["Hiring signal, 0 to 100", "Shows how active a company’s hiring looks. It adds the number of open jobs (up to 30), jobs opened minus jobs closed in 90 days (30), funding stage and date (25), and how recently we read the board (15). It is not your chance of getting a job."],
                ["Evidence confidence, 0 to 100", "Shows how good our data is for that company. It adds how recent the checks are (40), whether we read the company’s own board (30), how complete the record is (20), and whether a second source agrees (10)."],
                ["Posting health, 0 to 100", "Higher means more signs that postings are old. It adds jobs open more than 90 days (35) and 60 days (10), jobs closed and posted again (20), many openings while the team is not growing (25), and no new jobs for a long time (10). We need at least 3 open jobs. Team size comes from outside data services. It can be late or wrong. We often have none, and then that part counts as zero. A high number does not prove that a job is fake, or that the company did something wrong."],
                ["Expected hiring dates", "For companies that raised money but have no jobs yet, we estimate when jobs can appear. With few past examples, the estimate uses our own starting assumptions. The company page shows what each estimate is based on."],
              ]} />
            </Section>

            <Section id="next-roles" title="Most probable next types of role">
              <p>For companies with an Ashby job board, we estimate which types of role they will post in the next 30 days. We use 10 types, such as sales or operations, because nobody can know the exact title. The estimate uses the company’s own open and recent jobs, how fast it posts, its sector, and how often startups post each type. It does not use a recent raise, because we do not have enough cases to measure that.</p>
              <Facts rows={[
                ["Our test", "In December 2026 we made forecasts for two past 30-day periods, with data from before each period only. In 415 cases the company then posted a job. One of our 3 types was correct in 79% of them. The 3 most common types were correct in 76%, so our gain is small. Our 3 types covered 50% of all the types that the companies posted, and the common ones covered 46%."],
                ["The percentages", "When we said about 24%, it happened 26% of the time. When we said about 38%, it happened 45%. We tested few forecasts above 50%, so we show only “50% or more”."],
                ["Early signal", "This is the most probable type with no open job at the company. In 275 cases the company posted a type that it did not have open. The early signal was correct in 39% of them, and the most common type in 37%. Treat it as a hint."],
                ["After a raise", "On the page of a company that raised in the last 90 days, we also show what other startups posted in the 30 days after the same round. We counted 94 companies: 18 Seed, 35 Series A, 28 Series B and 13 Series C. Jobs that closed before our count are missing. These are counts, not a forecast. In our test, a separate list for each round did not predict better than one list for all rounds."],
                ["What it does not show", "It is about job posts, not hires. Companies fill some jobs without a post. We save the forecasts each week before we know the result, and we score them after 7, 14 and 30 days."],
                ["Our live score", liveScoreText(liveScore)],
                ["How we improve it", "We look at which roles we named and which we missed. A new version replaces the old one only when it did better on at least " + MIN_CASES_TO_CHANGE + " companies that it did not learn from, and luck does not explain the gain. It must also find at least as many of the posted types."],
              ]} />
            </Section>

            <Section id="gaps" title="What is missing">
              {data ? (
                <Facts rows={[
                  ["Most startups", `We know the websites of ${nf.format(data.domains)} startups, but we read job boards for only ${nf.format(data.boards)} companies (${pct(data.boards, data.domains, 1)}). If a company is not here, it can still be hiring.`],
                  ["An even spread", `The five largest companies have ${pct(data.topFiveRoles, data.openRoles)} of all open jobs here. Many of our companies come from Y Combinator. Our totals describe our list, not the whole market.`],
                  ["Pay", `We show pay for ${nf.format(data.withPay)} of ${nf.format(data.openRoles)} open jobs. Most of the other postings do not state pay. We can also miss a pay range, so open the posting to be sure.`],
                  ["Funding stage", `We have a stage for ${nf.format(data.companiesWithStage)} of ${nf.format(data.companies)} companies.`],
                  ["Work arrangement", `${nf.format(data.noArrangement)} open jobs do not say if they are remote, hybrid or on-site.`],
                  ["Many raises", "In an early check in December 2026, we missed most of the large US rounds. We have added more news sources since then, and we have not measured the result yet."],
                ]} />
              ) : (
                <p>We cover a small part of all startups. If a company is not here, it can still be hiring.</p>
              )}
            </Section>

            <Section id="check" title="Check our work">
              <p>
                On {shortDate(SAMPLE_CHECK.date)} we compared random open jobs with the original postings. This was our own
                check, not an outside audit, and the sample is small.
              </p>
              <Facts rows={[
                ["Still live", `${SAMPLE_CHECK.live[0]} of ${SAMPLE_CHECK.live[1]} jobs`],
                ["In the US or Canada", `${SAMPLE_CHECK.country[0]} of ${SAMPLE_CHECK.country[1]} jobs`],
                ["Remote, hybrid or on-site label confirmed", `${SAMPLE_CHECK.arrangement[0]} of ${SAMPLE_CHECK.arrangement[1]} jobs. Most of the others do not state it.`],
              ]} />
              <p>You can check the same data yourself. No account is necessary.</p>
              <ul className="hm-links">
                <li><Link href="/api/v1/boards">Every board, with its last and next check</Link></li>
                <li><Link href="/api/v1/pipeline">The result of the latest run</Link></li>
                <li><Link href="/exports/jobs.jsonl">All jobs as a file</Link></li>
                <li><Link href="/api/v1/raises">Raises with their sources</Link></li>
                <li><Link href="/llms.txt">Guide for developers and AI agents</Link></li>
                <li><a href={WIKI_URL} target="_blank" rel="noreferrer">The wiki: each rule, and the file that does it</a></li>
                <li>{SHOW_GITHUB_LOGO ? <GitHubLink /> : <a href={REPO_URL} target="_blank" rel="noreferrer">Source code on GitHub</a>}</li>
              </ul>
              <p>
                Did you find a wrong job, date or raise?{" "}
                <a className="a-link hm-inline" href={`${REPO_URL}/issues/new`} target="_blank" rel="noreferrer">Report it on GitHub</a>{" "}
                and include the link to the posting.
              </p>
            </Section>
          </div>
        </div>
      </div>
    </main>
  );
}
