# JS-gap test

This test measures how many careers pages that plain fetch can't read (the "no-jobs-seen" bucket of the `AUDIT_MODE=yc-sample` coverage audit) turn readable in a headless browser.

1. `AUDIT_MODE=yc-sample AUDIT_SIZE=300 pnpm exec tsx scripts/radar/coverage-audit.ts > audit.txt`
2. Put the `no-jobs-seen`/`unreachable` rows into `urls.txt` as `name|https://root`
3. `node render.mjs urls.txt out.jsonl` (needs `playwright`; run it in a capped container)
4. `python3 summarize.py out.jsonl`
