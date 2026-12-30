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

Almost all raises come from funding news and SEC filings. A few old ones came from public posts or funding lists. We list a raise only when we can link to a public source that is not a person's post.

An SEC filing here is a Form D: a notice that a US company sends to the Securities and Exchange Commission, a government agency, when it sells shares privately.

## How often we look

| What | When |
| --- | --- |
| Funding news and SEC filings | Every day |
| News search | Twice a day |
| Job board of a company that raised in the last 7 days | Every day |
| Job board of a company that raised 8 to 30 days ago | Every week |
| Older raises | Every 14 days, five times at most |

When we find the board, the company's jobs go on the site and the normal board checks start.

## What is a fact, and what is an estimate

| Field | What it is |
| --- | --- |
| Amount and date | From the source |
| Round, from news | From the source |
| Round, from a filing | **Estimate.** A filing gives an amount but no round name |
| Country | From the source, or "not stated" |
| Confirmed | A second source agrees |

## The right website

Two companies can have the same name. So a name match is not proof. A fact from the raise must also be on the website, for example the phone number in the filing, a named person, or the round itself. Two equal candidates give no answer.

## Limits

- We miss rounds. In an early check in December 2026, we missed most of the large US rounds. We added sources after that, and we have not measured the result yet.
- An AI model reads the headlines. Open the source before you rely on a number.

Code: `lib/radar/raises.ts`, `lib/radar/verify.ts`, `lib/radar/company-site.ts`, `lib/radar/raise-lookup-plan.ts`. More detail: [raise radar](../radar.md).
