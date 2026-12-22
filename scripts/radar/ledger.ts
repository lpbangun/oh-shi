/**
 * Spend ledger for a script run. It opens with the stored month-to-date spend
 * and saves what the run spends to the app. It also saves during the run,
 * because a run that is cancelled or times out has already spent the money.
 */
import { memorySpendLedger, summarizeSpend, totalCapFromEnv, type SpendKind, type SpendLedger, type SpendRecord } from "../../lib/radar/spend";

export type RunLedger = SpendLedger & { entries: SpendRecord[]; save(): Promise<void> };

type Options = {
  runKey: string;
  /** Needs OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN (OHSHI_BASE_URL / INGEST_TOKEN also accepted). */
  env: Record<string, string | undefined>;
  /** Paid calls between saves. */
  saveEvery?: number;
  fetcher?: typeof fetch;
};

type StoredSpend = { totals: Record<SpendKind, number>; byProvider: Array<{ provider: string; usd: number }> };

export async function openRunLedger({ runKey, env, saveEvery = 20, fetcher = fetch }: Options): Promise<RunLedger> {
  const base = (env.OHSHI_BASE_URL?.trim() || env.OH_SHI_BASE_URL?.trim() || "").replace(/\/+$/, "");
  const token = env.INGEST_TOKEN?.trim() || env.OH_SHI_INGEST_TOKEN?.trim() || "";
  const api = async <T>(pathname: string, body?: unknown): Promise<T> => {
    const response = await fetcher(`${base}${pathname}`, {
      method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`${pathname} -> HTTP ${response.status}`);
    return response.json() as Promise<T>;
  };
  let stored: StoredSpend;
  try {
    stored = await api<StoredSpend>("/api/internal/radar/context?part=spend");
  } catch (error) {
    // Unknown month-to-date spend: assume the cap is reached rather than overspend.
    console.warn(`spend lookup failed, paid calls disabled this run: ${(error as Error).message}`);
    stored = { totals: { llm: Number.POSITIVE_INFINITY, treg: Number.POSITIVE_INFINITY }, byProvider: [] };
  }
  const ledger = memorySpendLedger({ ...stored.totals, byProvider: stored.byProvider }, totalCapFromEnv(env));
  // The app replaces rows by run key, so each save sends the run's totals. Saves
  // run one after the other: an older total must not overwrite a newer one.
  let queue: Promise<void> = Promise.resolve();
  const save = () => {
    const next = queue.then(async () => {
      const records = summarizeSpend(ledger.entries);
      if (records.length) await api("/api/internal/radar/import", { kind: "spend", run_key: runKey, records });
    });
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    ...ledger,
    save,
    async record(entry) {
      await ledger.record(entry);
      if (ledger.entries.length % saveEvery === 0) await save().catch((error) => console.warn(`spend save failed, retried later: ${(error as Error).message}`));
    },
  };
}
