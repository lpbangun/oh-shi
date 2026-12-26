// Per-host pacing for board checks. Requests to one host run one at a time
// with a minimum gap, so a run never bursts a rate-limited host (YC company
// pages and Workable answered bursts with HTTP 429). Other hosts proceed in
// parallel under the refresh's overall concurrency.

export const HOST_GAP_MS: Record<string, number> = {
  // 105 YC pages answered 429 at 1.5 s and 12 a call once a run made 35 calls
  // (25 Dec 2026), so YC gets a longer gap and fewer pages a call.
  yc: 3_000,
  workable: 1_500,
  structured: 1_000,
  smartrecruiters: 1_000,
};
export const DEFAULT_HOST_GAP_MS = 250;

/**
 * Most boards a run checks per provider. Over-quota boards stay due and are
 * picked first next run (selection is oldest-verified first).
 */
export const PROVIDER_RUN_CAPS: Record<string, number> = {
  yc: 6,
  workable: 10,
  structured: 10,
};

export function applyProviderCaps<T extends { provider: string }>(
  sources: T[],
  caps: Record<string, number> = PROVIDER_RUN_CAPS
) {
  const used = new Map<string, number>();
  return sources.filter((source) => {
    const cap = caps[source.provider];
    if (cap === undefined) return true;
    const count = used.get(source.provider) || 0;
    if (count >= cap) return false;
    used.set(source.provider, count + 1);
    return true;
  });
}

export class HostPacer {
  private tails = new Map<string, Promise<unknown>>();
  private last = new Map<string, number>();

  constructor(
    private gaps: Record<string, number> = HOST_GAP_MS,
    private sleep: (ms: number) => Promise<unknown> =
      (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private clock: () => number = () => Date.now()
  ) {}

  run<T>(host: string, task: () => Promise<T>): Promise<T> {
    const gap = this.gaps[host] ?? DEFAULT_HOST_GAP_MS;
    const previous = this.tails.get(host) || Promise.resolve();
    const next = previous.catch(() => undefined).then(async () => {
      const wait = (this.last.get(host) ?? -Infinity) + gap - this.clock();
      if (wait > 0) await this.sleep(wait);
      try {
        return await task();
      } finally {
        this.last.set(host, this.clock());
      }
    });
    this.tails.set(host, next);
    return next;
  }
}
