# Early signals: people who say they are hiring

Founders and managers sometimes write in a public post that they are hiring. Some of these jobs are on no job board. We call these posts early signals. We show them apart from the open jobs, and we never count them as open jobs. We find them through outside search services.

```mermaid
flowchart TD
  A["Public post: my company is hiring"] --> B{"Is the writer a founder or the manager of the job?"}
  B -- "Yes" --> D{"Is there a clear job, in the writer's own words?"}
  B -- "Recruiter" --> X["Leave it out"]
  B -- "Colleague" --> C{"Job on no board, and asks for messages?"}
  C -- No --> X
  C -- Yes --> D
  D -- No --> X
  D -- Yes --> E["Compare with the company's job board"]
  E --> F["Show it as: Not on the job board, Also listed, or Not checked"]
  F --> G["After 14 days, delete the name, title and links from the signal"]
```

We also leave out shared posts, people with many job posts, companies outside the US and Canada, stock-listed companies, and work without fixed pay. When a post gives a link to apply, the job is already on a board and the writer does not ask for messages, we leave it out too.

## What we show

The person's name, title and company, the job, the date, and a link to the post. We write the facts in our own words. We do not store the words of the post.

We keep a list of accounts that write about hiring for longer. That list is not public, and we use it only to find new posts.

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
