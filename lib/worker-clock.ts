/**
 * The Worker's own timer (Cloudflare cron). GitHub starts its schedules hours
 * late, so the work that needs no other machine runs here: each tick makes one
 * call to our own refresh route, which checks the boards that are due or reads
 * the queue of new companies. The GitHub refresh stays as the backup; both ask
 * the database what is due, so a second runner finds less to do.
 */
export const BOARD_CRON = "*/10 * * * *";
export const DISCOVERY_CRON = "5-59/10 * * * *";
export const WORKER_CRONS = [BOARD_CRON, DISCOVERY_CRON];

type Send = (request: Request) => Promise<Response>;

export async function runWorkerCron(event: { cron: string; scheduledTime: number }, token: string | undefined, send: Send) {
  if (!token) throw new Error("INGEST_TOKEN is not set, so the timer cannot start the refresh.");
  const boards = event.cron === BOARD_CRON;
  const path = boards ? "phase=canonical" : "phase=discovery&sources=skip&limit=10";
  const response = await send(new Request(`https://worker.internal/api/internal/refresh?${path}`, {
    method: "POST",
    // One key for each tick: Cloudflare can deliver the same tick twice.
    headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": `cron-${boards ? "boards" : "discovery"}-${event.scheduledTime}` },
  }));
  const body = await response.json().catch(() => null) as { error?: string; canonical?: { boards?: number; opened?: number; closed?: number }; discovery?: { candidates_processed?: number } } | null;
  // 502 with a canonical part means that boards were checked and an alarm was raised.
  if (!response.ok && !body?.canonical) throw new Error(`Refresh tick failed: HTTP ${response.status} ${body?.error || ""}`.trim());
  const line = boards
    ? `boards ${body?.canonical?.boards ?? 0}, opened ${body?.canonical?.opened ?? 0}, closed ${body?.canonical?.closed ?? 0}`
    : `new companies read ${body?.discovery?.candidates_processed ?? 0}`;
  console.log(`Timer ${event.cron}: HTTP ${response.status}, ${line}.`);
  return line;
}
