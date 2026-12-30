# What AI does

AI reads text and answers small questions. It never decides that a job is open or closed: only the employer's job board does that.

**Where does AI help, and where not?**

```mermaid
flowchart LR
  accTitle: Where AI helps
  accDescr: Job boards go to the site through fixed rules with no AI. AI reads news and posts, a second reading looks for mistakes, and then fixed rules decide what the site shows.
  board["Company job board"] -->|"no AI"| rules["Fixed rules"]
  text["News and public posts"] --> ai["AI reads the text"]
  ai --> second["AI looks for mistakes"]
  second --> rules
  rules --> site["The site"]
```

1. A job board gives a list of jobs. Fixed rules compare it with the last list.
2. News and posts are free text. AI picks out facts, such as the company and the round.
3. For news and hiring posts, a second reading looks for mistakes. Then fixed rules decide.
4. When AI gives no answer, we do not guess. The fact stays empty, the item waits, or simple rules read it.

## Each AI step

| Question for the AI | Where you see the result | Name in the code |
| --- | --- | --- |
| Does this headline report a startup's own funding round? | Raises | `news_raise` |
| Which rounds does this weekly overview list? | Raises | `roundup_extract` |
| Is this post about hiring or about a raise? | Raises, posts for AI agents | `x_classify` |
| Is this raise real, new and from this company? | Raises | `raise_verify` |
| Which funding rounds does this company have? | Company stage | `funding_stage` |
| Does the evidence show this stage? | Company stage | `funding_stage_verify` |
| Does this person hire for their own company, and for which job? | Early signals | `people_hiring`, `people_hiring_linkedin` |
| Is there a mistake in that reading? | Early signals | `people_publish_check` |
| Which website belongs to the company of the post? | Early signals | `people_company_site` |
| In which country is that company, and is it on a stock market? | Early signals | `people_site_facts` |
| Does this careers page list all of its jobs, so that we can compare the post with it? | Early signals | `people_careers_page` |
| Is the job of the post already on the job board? | Early signals | `people_role_match` |
| Do these job listings belong to this company, or to another one with the same name? | Hints about jobs, not open jobs | `linkedin_employer` |
| Which field is this company in? | Company category | `scripts/radar/company-fields.ts` |
| Is this new company decent: its own product, real customers and real jobs? | Which new companies enter the list | `scripts/sources/decent-judge.ts` |
| Does this job fit the words that you typed? | Search | `lib/search-check.ts` |
| Which jobs are close in meaning to your words? | Search | `lib/meaning-search.ts` |

## What can go wrong

AI can misread a joke, an old round or a company with a common name. Each raise and each signal links to its source, so that you can check it.

The AI models run at outside companies. The [privacy page](https://ohshi.work/privacy) says which data they get.
