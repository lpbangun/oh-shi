# Agent rules for OH SHI

## Cost: cheapest option first

Before you use a paid data source, API or connector, do these steps in order:

1. Use data that we already have (our D1 tables, exports, earlier runs).
2. Use a free source (official public APIs, ATS feeds, free tiers such as the Monid "Simple Free Tools" endpoints, Wayback, GitHub, DOL data).
3. Use the cheapest paid source that gives the needed field. Compare prices on Monid and Treg (`monid_discover` and `monid_inspect` are free) before you choose.
4. Use a paid source only for the records that the free steps could not decide. Do not run a paid source on all records "to be safe".

Rules:

- Before any paid call, name the provider, the endpoint, the price per call, the number of calls and the total cost. Get the owner's approval in the project thread.
- Set `maxCost` (or the provider's cost cap) on every paid call.
- Do not add a new paid connector or subscription without approval. More connectors make the monthly bill larger.
- Do not start recurring (monthly or daily) paid use without approval. A one-time approval does not cover recurring use.
- Log every paid call with its cost. A record that a paid step skipped because of a budget cap is "unknown", never "no".
- LLM calls: use only the models that the owner approved (see project notes). Name the model and the estimated cost before a paid test.
