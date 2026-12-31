# Early signals: people who say they are hiring

Founders and managers sometimes write in a public post that they are hiring. Some of these jobs are on no job board. We call these posts early signals. We show them apart from the open jobs, and we never count them as open jobs. We find them through outside search services.

Twice a day we look again for the website of a company in an early signal that has no website. A site counts only when its home page names the company, or a company with exactly that name is on our own list, and one of three facts proves it: the writer's first and last name is on the site, a role from the post equals a job title on the site's own board, or a web search result names the writer, the company and the site. A parked page, a name match alone, or two different proven sites give no website, because a wrong logo is worse than none.

**Which posts do we show?**

```mermaid
flowchart TD
  accTitle: Which hiring posts we show
  accDescr: A post with a job or real openings from a founder or the manager of the job is shown for 14 days. A post from a colleague is shown only if the job is on no board and the person asks for messages. Posts from recruiters and posts with no job are not shown.
  post["Public post: my company is hiring"] --> who{"Who wrote it?"}
  who -->|"founder or manager of the job"| clear{"Does it name a job, or real openings?"}
  who -->|"a colleague"| extra{"Is the job on no board, and does the person ask for messages?"}
  who -->|"a recruiter"| out["Not shown"]
  extra -->|"yes"| clear
  extra -->|"no"| out
  clear -->|"no"| out
  clear -->|"yes"| show["Shown for 14 days, then we delete the name, title and links"]
```

A card has the mark "Not on the job board" only when we read the company's job board and did not find the role. A card with no mark means that the role is also listed (then the card has a link to the posting), or that we could not check the board.

We also leave out shared posts, people with many job posts, companies outside the US and Canada, stock-listed companies, work without fixed pay, and searches for a co-founder. A sales job with commission on top of fixed pay stays. We also leave out a post when all four are true: it has a link to apply, the job is not missing from the job board, the writer does not ask for messages, and the post has more than 30 replies. Then an answer is not likely. At a large company, the writer must ask for messages.

"Real openings" means a post such as "we have many open roles" from a founder or a manager. It counts when the job board has open jobs, or when the person asks for messages.

## What we show

The person's name, title and company, the job, the date, and a link to the post. We write the facts in our own words. We do not store the words of the post.

After the 14 days, we still keep a private list of accounts that write about hiring. We use it only to find new posts. The [privacy page](https://ohshi.work/privacy) says how long an account stays on it.

## What we do not do

- We do not guess who a hiring manager is.
- We do not look for private email addresses or phone numbers.
- We do not say that a job is missing from a board when we could not read that board.

## What a signal does not prove

A post is a hint, not a verified job. The role can be filled before you write.

## Mistakes

An AI model reads the posts, and a second reading looks for its mistakes. No person checks each post before it shows, so an error is possible.

## If you are in a post

Use the [removal form](https://ohshi.work/removal). You do not have to give a reason. The [privacy page](https://ohshi.work/privacy) says what we keep and for how long.

Code: `lib/people/scan.ts`, `lib/people/store.ts`, `lib/people/removals.ts`
