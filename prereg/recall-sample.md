# Recall sample (criterion e) — pre-registered
Recorded: 2026-12-20T07:00Z, BEFORE querying any OH SHI company/job data (only the repo's default-branch name was looked at).

## How chosen
- Source: the checker's own knowledge of venture-funded startups (seed to late-stage private), HQ or main hiring in US/Canada,
  known to post jobs on a public ATS board (Greenhouse, Ashby or Lever). Not drawn from OH SHI, Treg, or any list the builder uses.
- Bias, stated up front: this is a convenience sample of well-known companies, skewed to AI/dev-tools/fintech and to larger boards.
  It is not a random draw from all funded startups, so it tests recall on prominent companies, not the long tail.
- Fixed order below. Rule: walk the list in order; a company counts toward the 30 only if the checker's workflow finds its board
  (trying the slug guesses on each ATS) with >=1 live US/Canada/remote-US job. Take the first 30 that qualify. No swaps after this commit.
- Denominator per company = live US/Canada/remote-US jobs on its ATS board at check time. Numerator = those found on OH SHI (matched by posting URL/id, then by normalized title).

## Ordered list (name | slug guesses)
1. Ramp | ramp
2. Vanta | vanta
3. Linear | linear
4. Retool | retool
5. Clay | claylabs, clay
6. Glean | gleanwork, glean
7. Cohere (CA) | cohere
8. Wealthsimple (CA) | wealthsimple
9. Faire | faire
10. Anduril | andurilindustries, anduril
11. Figure AI | figureai, figure
12. Perplexity | perplexity, perplexityai
13. Anysphere (Cursor) | anysphere, cursor
14. Decagon | decagon
15. Sierra | sierra
16. Hebbia | hebbia
17. Abridge | abridge
18. Hightouch | hightouch
19. Vercel | vercel
20. Writer | writer
21. Runway | runwayml, runway
22. Persona | persona
23. Benchling | benchling
24. Ironclad | ironcladhq, ironclad
25. Replit | replit
26. Modal | modal
27. Baseten | baseten
28. Temporal | temporaltechnologies, temporal
29. Ada (CA) | ada, adasupport
30. 1Password (CA) | 1password, agilebits
31. Shield AI | shieldai
32. Mercury | mercury
33. Notion | notion
34. Supabase | supabase
35. Harvey | harvey
36. Clio (CA) | clio
37. Hex | hex, hextechnologies
38. Plaid | plaid
39. Brex | brex
40. Rula | rula
