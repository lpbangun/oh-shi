import { exportJobPages, jobExportVersion } from "@/lib/data";
import { requestMatchesEntityTag, weakEntityTag } from "@/lib/conditional-cache";

export const dynamic = "force-dynamic";

/**
 * All stored jobs (open and closed), one JSON object per line. Streamed page
 * by page so the file can grow without hitting the Worker memory/CPU limit.
 */
export async function GET(request: Request) {
  const entityTag = await weakEntityTag(await jobExportVersion());
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "ETag",
    "Cache-Control": "public, max-age=300, s-maxage=900",
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Content-Disposition": 'inline; filename="oh-shi-jobs.jsonl"',
    ETag: entityTag,
  };
  if (requestMatchesEntityTag(request, entityTag)) return new Response(null, { status: 304, headers });
  const encoder = new TextEncoder();
  const pages = exportJobPages(true);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await pages.next();
        if (next.done) return controller.close();
        controller.enqueue(encoder.encode(next.value.map((item) => JSON.stringify(item)).join("\n") + "\n"));
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, { headers });
}
