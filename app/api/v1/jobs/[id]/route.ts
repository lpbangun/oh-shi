import { apiEnvelope, getJobById, getJobListingDates } from "@/lib/data";
import { getOldJob } from "@/lib/old-links";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const job = await getJobById(id);
  if (!job) {
    const old = await getOldJob(id);
    if (old?.jobId && old.jobId !== id) return Response.redirect(new URL(`/api/v1/jobs/${old.jobId}`, request.url).href, 308);
    return Response.json({ error: "Job not found", ...(old ? { last_known: { title: old.title, company: old.companyName, url: old.url } } : {}) }, { status: 404 });
  }
  return Response.json(apiEnvelope({ ...job, listingDates: await getJobListingDates(job) }), {
    headers: { "Cache-Control": "public, max-age=180, s-maxage=600" },
  });
}
