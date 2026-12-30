# Raises

A raise is a funding round of a startup. New money often comes before new jobs, so we connect each raise to the company's job board when we can.

```mermaid
flowchart LR
  N["Funding news"] --> R["Read company, amount and round"]
  S["SEC Form D filings"] --> R
  R --> V["Second check: is it a startup raise?"]
  V --> M["Join reports of the same round"]
  M --> W["Find the company's website"]
  W --> B["Find its job board"]
```

Almost all raises come from funding news and SEC filings. A few come first from public posts or funding lists. We list a raise only when we can link to a public source that is not a person's post.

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

Code: `lib/radar/raises.ts`, `lib/radar/verify.ts`, `lib/radar/company-site.ts`. More detail: [raise radar](../radar.md).
