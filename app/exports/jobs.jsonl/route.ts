import { exportJobPages, jobExportStats } from "@/lib/data";
import { requestMatchesEntityTag, weakEntityTag } from "@/lib/conditional-cache";

export const dynamic = "force-dynamic";

/**
 * All stored jobs (open and closed), one JSON object per line. Streamed page
 * by page so the file can grow without hitting the Worker memory/CPU limit.
 *
 * X-Total-Count gives the number of job lines to expect. Each page read is
 * tried again when D1 is overloaded. If the export still cannot finish, the
 * last line is {"error":"export_incomplete",...} and the stream ends with an
 * error, so a cut file never looks complete.
 */
export async function GET(request: Request) {
  const { count, version } = await jobExportStats();
  const entityTag = await weakEntityTag(version);
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "ETag, X-Total-Count",
    "Cache-Control": "public, max-age=300, s-maxage=900",
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Content-Disposition": 'inline; filename="oh-shi-jobs.jsonl"',
    ETag: entityTag,
    "X-Total-Count": String(count),
  };
  if (requestMatchesEntityTag(request, entityTag)) return new Response(null, { status: 304, headers });
  const encoder = new TextEncoder();
  const pages = exportJobPages(true);
  let written = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await pages.next();
        if (next.done) return controller.close();
        written += next.value.length;
        controller.enqueue(encoder.encode(next.value.map((item) => JSON.stringify(item)).join("\n") + "\n"));
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        controller.enqueue(encoder.encode(JSON.stringify({
          error: "export_incomplete",
          written,
          expected: count,
          reason,
          retry: "The database was busy. Download the file again in a minute.",
        }) + "\n"));
        controller.error(error);
      }
    },
  });
  return new Response(stream, { headers });
}
