# Agent rules for OH SHI

## Cost: cheapest option first

Use this order for every data or AI need. Do not skip a step.

1. **Our own data.** The D1 tables, exports and earlier runs.
2. **Free sources.** Job-board feeds, SEC, RSS, public APIs, free tiers.
3. **The cheapest paid source that has the needed field.** Compare prices on Treg and Monid first; their search is free. Use it only for the records that steps 1 and 2 could not decide.

### Before you pay

- Tell the owner the provider, the price per call, the number of calls and the total. Wait for a "yes" in the project thread.
- Test on a small sample first. Set a cost limit on each call (`maxCost`, or the provider's own cap).
- A "yes" for one test is not a "yes" for daily or monthly use. Ask again for that.
- Use only the AI models that the owner approved.
- If a cap stops a check, the answer is "unknown", never "no".

### Paid calls in the code

- **One shared limit.** `PAID_MONTHLY_CAP_USD` covers all paid data and AI calls together (default $5 a month; hosting is not in it, and AI has $3 and Treg $2 of it). `0` stops all paid calls. Do not raise it without the owner.
- **Each step has its own limit and off switch.** Treg endpoints are listed in `TREG_STEPS` (`lib/radar/treg.ts`) with a price, a monthly cap and a step name. `PAID_STEPS_OFF=x-search,llm` stops steps by name. An endpoint that is not in the list is refused.
- **Each cent goes in the ledger.** Call Treg through `tregCall` and AI models through `completeJson`, with the ledger from `openRunLedger` (`scripts/radar/ledger.ts`). Do not call a paid API with a plain `fetch`.
- Paid calls that you make by hand through a connector are not in the ledger. Write their total cost in the project thread.

### Before you add a connector or a paid endpoint

Show what it finds that the current tools cannot, on a small sample, with the cost per useful result. If the gain is small, do not add it. More connectors make the bill larger.
