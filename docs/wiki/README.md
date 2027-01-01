# OH SHI wiki

How OH SHI works, in short pages. You can check each rule: the page names the file that does it.

| Page | What it answers |
| --- | --- |
| [Jobs](jobs.md) | Where do jobs come from, and when does a job open or close? |
| [Early signals: people who say they are hiring](hiring-posts.md) | Which public posts do we show, and what do we delete? |
| [Raises](raises.md) | How do we find funding rounds, which facts are estimates, and which roles may come next? |
| [Numbers and scores](numbers.md) | How do we count, and what is in each score? |
| [What AI does](what-ai-does.md) | Which steps use AI, and what does AI never decide? |
| [What runs each day](daily-jobs.md) | Which jobs run by themselves, at what time, and who sees a failure? |
| [Use the data](use-the-data.md) | How do I connect an AI agent, call the API or download the files? |
| [Check our work](check-our-work.md) | How can I prove that a job, a date or a rule is right? |

**What goes in, and what comes out?**

```mermaid
flowchart LR
  accTitle: OH SHI in one picture
  accDescr: Job boards, funding news and hiring posts go into OH SHI, which checks and compares them. The website and AI agents show the same result.
  boards["Company job boards"] -->|"prove that a job is open"| ohshi["OH SHI checks and compares"]
  money["Funding news and filings"] -->|"show who raised money"| ohshi
  posts["Public hiring posts"] -->|"give hints"| ohshi
  ohshi -->|"for people"| site["Website"]
  ohshi -->|"for software"| agents["AI agents, API and files"]
```

The website and the agents read the same data.

**Which part does the work?**

```mermaid
flowchart LR
  accTitle: The three parts of OH SHI
  accDescr: The daily jobs run on GitHub and send what they find to our server on Cloudflare. The server also checks the job boards by itself every 10 minutes. It keeps all facts in one database, and the website and AI agents read from it.
  jobs["Daily jobs, on GitHub"] -->|"send raises, posts and new companies"| server["Our server, on Cloudflare"]
  boards["Company job boards"] -->|"read by the server every 10 minutes"| server
  server <-->|"keeps the facts"| data[("One database")]
  server -->|"shows the facts"| people["Website and AI agents"]
```

Each time, the server reads only the boards that are due. If GitHub stops, the website and the checks of the job boards go on: see [What runs each day](daily-jobs.md#what-happens-when-a-part-stops).

## Four rules

1. **Only the employer's own page proves that a job is open.** News, posts and lists are hints.
2. **One bad read never closes a job.**
3. **What we do not know stays empty.** The site then says "not stated" or "not checked".
4. **An estimate is called an estimate.**

## What OH SHI is not

It is not the full startup market. It does not apply for you, and it does not know if a company interviews now.

For the code, read the [architecture](../architecture.md) and the [map for coding agents](../agent-map.md).
