# Check our work

Do not trust us. Use these links.

| Question | Where to look |
| --- | --- |
| Is this job real and still open? | The link on the job page goes to the employer's posting |
| When did you last read this board? | [/api/v1/boards](https://ohshi.work/api/v1/boards) |
| What happened to this job? | `/api/v1/jobs/<id>` has its dates: first seen, last seen, listed and closed |
| Did the last run work? | [/api/v1/pipeline](https://ohshi.work/api/v1/pipeline) |
| Does the alarm work? | [/api/v1/pipeline/selftest](https://ohshi.work/api/v1/pipeline/selftest) gives the alarm code bad inputs. Each case must fail |
| How much do you cover? | [/api/v1/coverage](https://ohshi.work/api/v1/coverage) |
| Which code is live? | `deployed_sha` in the same answer is a commit in this repository |
| Where does a raise come from? | [/api/v1/raises](https://ohshi.work/api/v1/raises) gives the source |

## Run it yourself

```bash
git clone https://github.com/lpbangun/oh-shi.git
cd oh-shi
corepack enable && pnpm install --frozen-lockfile
pnpm dev      # local site with sample data, no secrets
pnpm check    # all tests
```

## Known gaps

- We follow a small part of all startups. If a company is not here, it can still be hiring.
- A few large companies hold many of the jobs. Our totals describe our list, not the market.
- Many postings state no pay and no visa rule.
- An AI model reads news and posts. It can be wrong.
- Our last check by hand was on 22 December 2026: 30 of 30 jobs were still open. That sample is small, and the check was our own.

## Tell us

- Wrong job, date or raise: [open an issue](https://github.com/lpbangun/oh-shi/issues/new) with the link to the posting.
- You are named and want it removed: use the private [removal form](https://ohshi.work/removal). Do not open an issue.
- A security problem: read [SECURITY.md](../../SECURITY.md). Do not open an issue.
