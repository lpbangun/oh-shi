/**
 * Free raise confirmation + public LinkedIn headcount, runnable on its own
 * (Actions, a VPS cron). Same as `tsx scripts/radar/run.ts free-check`.
 *
 *   FREE_CHECK_DRIVER=fetch|playwright|camofox  tsx scripts/radar/free-check.ts [--dry-run] [--max-calls=N]
 *
 * Logic lives in lib/radar/free-check/*; this file only selects the job.
 */
process.argv.splice(2, 0, "free-check");
await import("./run");

export {};
