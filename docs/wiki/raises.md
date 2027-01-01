# Raises

A raise is a funding round of a startup. New money often comes before new jobs, so we connect each raise to the company's job board when we can.

**How does a raise lead to open jobs?**

```mermaid
flowchart LR
  accTitle: From a raise to open jobs
  accDescr: Funding news and SEC filings report a raise. We check that it is a real startup raise, find the company's own website, and then look for its job board.
  source["Funding news or SEC filing"] -->|"reports a raise"| check["We check that it is a startup raise"]
  check -->|"passes"| site["We find the company's own website"]
  site -->|"leads to"| jobs["Its job board and open jobs"]
```

A raise stays on the list also when we find no website or no job board.

Almost all raises come from funding news and SEC filings. A few old ones came from public posts or funding lists. We list a raise only when we can link to a public source that is not a person's post. A raise that only a social post states (Instagram, TikTok, Reddit and similar) stays hidden until another source proves it.

An SEC filing here is a Form D: a notice that a US company sends to the Securities and Exchange Commission, a government agency, when it sells shares privately.

## How often we look

| What | When |
| --- | --- |
| Funding news and SEC filings | Every day |
| News search | Twice a day |
| Website of a raise that we did not check yet | Twice a day |
| Job board of a company that raised in the last 7 days | Every day |
| Job board of a company that raised 8 to 30 days ago | Every week |
| Older raises | Every 14 days, five times at most |

When we find the board, the company's jobs go on the site and the normal board checks start.

## What is a fact, and what is an estimate

| Field | What it is |
| --- | --- |
| Amount and date | From the source |
| Round, from news | From the source |
| Round, from a filing | **Estimate.** A filing gives an amount but no round name. We show no estimate when we know the stage of the company |
| Country | From the source, or "not stated" |
| Confirmed | A second source agrees |

## Round range

On the raises page, a slider with two handles picks a range of rounds. Its stops are Pre-seed, Seed, Series A, Series B, Series C and Series D or later. The last stop also holds growth rounds and IPOs. A raise whose round is unknown is in no range. A range includes estimated rounds, unless you turn on "Named rounds only", which keeps only rounds that a source named.

## Quiet raises

A quiet raise is a raise that we know only from an SEC filing, at a company with open jobs. It is a hint that fewer people look at the company now. It does not prove that the company will hire.

**When is a raise "quiet"?**

```mermaid
flowchart TB
  accTitle: When we call a raise quiet
  accDescr: A raise is quiet when an SEC filing is its only source, it is under 50 million dollars, we have no news of a raise of that company in the same half year, and the company has open jobs.
  filing{"Is an SEC filing the only source?"} -->|"yes"| size{"Under $50 million?"}
  size -->|"yes"| news{"News of a raise within half a year?"}
  news -->|"no"| jobs{"Does the company have open jobs?"}
  jobs -->|"yes"| quiet["Quiet raise"]
  filing -->|"no"| not["No label"]
  size -->|"no"| not
  news -->|"yes"| not
  jobs -->|"no"| not
```

- "No news" means that **we** found none. We checked 20 by hand in December 2026, before the size limit and the second news test: 6 had a story that we had missed.
- We leave out raises of $50 million or more. Such raises usually reach the news, also when we miss the story.

## Likely next roles

Beside a raise we show up to three types of role. They are estimates, not open jobs.

- **With a percentage:** the forecast for that company, from its own job board. It is the same forecast as on the company's page.
- **"Common after a Seed raise", without a percentage:** we have too little job history of that company. These are the types that other startups posted in the 30 days after such a round. "Seed-size" means that we estimated the round from the amount.
- **Nothing:** we have neither, or the common types do not fit. They fit when one of the company's newest open jobs is of such a type. Without open jobs, the field in the SEC filing must be technology.

## Likely next roles by round

The home page and the top of the raises page use up to five companies for each round: Seed, Series A, Series B, Series C, and D or later. These are the newest companies that raised in the last 30 days and have a guess. Each company is one sentence with its name, the amount, the round and the date.

On the home page one company is shown at a time. The block changes by itself every 8 seconds: Seed, Series A, Series B, Series C, D or later, then the next newest company of each round. It stops when a person picks a round. On the raises page a person picks the round from tabs and sees up to three companies of that round, one below the other.

The guess is the types of role (departments) from the tested forecast of the company's own job board. It is the same forecast as in the "Likely next roles" column. The round only sorts the companies. It is not where the guess comes from. The percentages and the "Why:" line (the fact from the company's own board behind the first likely role, such as how many new jobs of that type it posted in the last 90 days) are behind the "i" button. They are not written by a model.

"Open now" under the sentence shows real open jobs of the same company, up to three, as facts. Jobs of the guessed types come first, then the newest. On a phone the home block shows the first two. A company with no open job has no line.

A company with no forecast, or with no likely role, has no guess. It is not in the list. The common roles after a raise do not count as a guess here. A round with no such company says that there is no guess yet, and the same "i" panel says how many more companies raised that round in the last 30 days without a guess. When no company has a guess, the home page keeps its other raise block. On a computer the block has the large place on the home page and "Open roles right now" has the small one.

## The right website

Two companies can have the same name. So a name match is not proof. A fact from the raise must also be on the website, for example the phone number in the filing, a named person, or the round itself. Two equal candidates give no answer.

## Limits

- We miss rounds. In an early check in December 2026, we missed most of the large US rounds. We added sources after that, and we have not measured the result yet.
- An AI model reads the headlines. Open the source before you rely on a number.

Code: `lib/radar/raises.ts`, `lib/radar/verify.ts`, `lib/radar/company-site.ts`, `lib/radar/raise-lookup-plan.ts`. The block by round: `lib/home/next-by-round.ts`, `lib/likely-roles.ts`, `app/home/NextRoles.tsx`, `app/home/NextSentence.tsx`, `app/raises/NextTop.tsx`. More detail: [raise radar](../radar.md).
