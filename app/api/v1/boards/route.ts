import { env } from "cloudflare:workers";
import { apiEnvelope, ensureDatabase } from "@/lib/data";
import { deriveDiscoveryStatus, listPublicBoards } from "@/lib/pipeline-status";

export const dynamic = "force-dynamic";

// Every known job board with its public check schedule: when it was last
// checked, when it is next due, its check tier, and its failure count.
// Optional ?company=<companyId> narrows to one company.
export async function GET(request: Request) {
  await ensureDatabase();
  const company = new URL(request.url).searchParams.get("company")?.trim() || "";
  const all = await listPublicBoards(env.DB);
  const boards = company ? all.filter((board) => board.companyId === company) : all;
  const now = new Date().toISOString();
  const overdue = boards.filter((board) => board.enabled && board.scheduled &&
    board.nextCheckAt !== null && board.nextCheckAt < now).length;
  // New boards have no next check yet and are due at once; count them apart.
  const neverChecked = boards.filter((board) => board.enabled && board.scheduled &&
    board.nextCheckAt === null).length;
  return Response.json(apiEnvelope({
    total: boards.length,
    overdue,
    neverChecked,
    due: overdue + neverChecked,
    ...(company ? { discoveryStatus: deriveDiscoveryStatus(boards) } : {}),
    boards,
  }), { headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } });
}
