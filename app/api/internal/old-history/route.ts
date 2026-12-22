import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { countHistory, importHistory, MAX_HISTORY_ROWS, readHistoryRows, undoHistory } from "@/lib/old-history";

export const dynamic = "force-dynamic";

// History of the first ohshi.work site (ingest token required).
// Body: {"mode": "check" | "import", "rows": [...]} or {"mode": "undo"}. "check" writes nothing.
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!env.INGEST_TOKEN || request.headers.get("authorization") !== `Bearer ${env.INGEST_TOKEN}`) {
    return Response.json({ error: "Unauthorized." }, { status: 401, headers });
  }
  const body = await request.json().catch(() => null) as { mode?: unknown; rows?: unknown } | null;
  await ensureDatabase();
  if (body?.mode === "undo") return Response.json(await undoHistory(env.DB), { headers });
  const rows = readHistoryRows(body?.rows);
  if (!rows || (body?.mode !== "check" && body?.mode !== "import")) {
    return Response.json({ error: `Send mode check, import or undo, and 1 to ${MAX_HISTORY_ROWS} complete rows.` }, { status: 400, headers });
  }
  return Response.json(await (body.mode === "import" ? importHistory : countHistory)(env.DB, rows), { headers });
}
