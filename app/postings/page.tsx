import { pageMeta } from "@/lib/page-meta";
import { PostingsExplorer } from "@/app/home/PostingsExplorer";
import { getPostingsFacets, queryPostings } from "@/lib/home/postings";
import { postingsSearchParams, readPostingsFilters } from "@/lib/home/postings-shared";
import "@/app/home/postings.css";

export const dynamic = "force-dynamic";
export const metadata = pageMeta({
  title: "Startup job postings",
  description: "Open startup roles in the US and Canada, read from company careers pages, newest first.",
  path: "/postings",
});

export default async function PostingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const asked = new URLSearchParams();
  for (const [name, value] of Object.entries(await searchParams)) {
    const one = Array.isArray(value) ? value[0] : value;
    if (one) asked.set(name, one);
  }
  const filters = readPostingsFilters(asked);
  const [initial, facets] = await Promise.all([
    queryPostings(postingsSearchParams({ ...filters, page: 1 }), { days: null, limit: 40 }).catch((error) => {
      console.error("Postings could not load.", error);
      return { rows: [], total: 0, page: 1, limit: 40, nextPage: null, failed: true };
    }),
    getPostingsFacets().catch(() => ({ places: [], companies: [], sectors: [] })),
  ]);
  return (
    <main className="a-wrap">
      <header className="po-page-head">
        <h1 className="a-h1">Postings</h1>
        <p className="a-lede">Every open role in the US and Canada that we have read from a company careers page. The date is the day the company posted the role. Each row opens the role, and the link at the end goes to the original posting.</p>
      </header>
      <PostingsExplorer initial={initial} initialFilters={filters} facets={facets} />
    </main>
  );
}
