import { env } from "cloudflare:workers";
import { apiEnvelope, getCompanyById, getJobsForCompany } from "@/lib/data";
import { readTracker } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const company = await getCompanyById(id);
  if (!company) return Response.json({ error: "Company not found" }, { status: 404 });
  const [jobs, tracker] = await Promise.all([getJobsForCompany(id), readTracker(env.DB, company.domain).catch(() => null)]);
  return Response.json(apiEnvelope({ company, jobs, next_roles: tracker?.next_roles ?? null }), {
    headers: { "Cache-Control": "public, max-age=300, s-maxage=900" },
  });
}
