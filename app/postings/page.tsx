import type { Metadata } from "next";
import { PostingsExplorer } from "@/app/home/PostingsExplorer";
import { queryPostings } from "@/lib/home/postings";
import { COUNTRY_OPTIONS, FAMILY_LABELS } from "@/lib/home/postings-shared";
import "@/app/home/postings.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Postings",
  description: "Open startup roles in the US and Canada, read from company careers pages, newest first.",
  alternates: { canonical: "/postings" },
};

function first(v: string | string[] | undefined) {
  return (Array.isArray(v) ? v[0] : v)?.trim() || "";
}

export default async function PostingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const q = first(sp.q);
  const rawFamily = first(sp.family) || first(sp.role_family);
  const family = FAMILY_LABELS.find((f) => f.toLowerCase() === rawFamily.toLowerCase()) || "";
  const rawCountry = first(sp.country);
  const country = COUNTRY_OPTIONS.find(([value]) => value === rawCountry)?.[0] || "";
  const remote = first(sp.remote) === "1";
  const pay = first(sp.pay) === "1";
  const sort = first(sp.sort) === "listed_oldest" ? "listed_oldest" : "listed";
  const params = new URLSearchParams({ sort, limit: "40" });
  if (q) params.set("q", q);
  if (family) params.set("role_family", family);
  if (country) params.set("country", country);
  if (remote) params.set("remote", "1");
  if (pay) params.set("pay", "1");
  const initial = await queryPostings(params, { days: null, limit: 40 }).catch(() => ({ rows: [], total: 0, page: 1, limit: 40, nextPage: null }));
  return (
    <main className="a-wrap">
      <header className="po-page-head">
        <h1 className="a-h1">Postings</h1>
        <p className="a-lede">Every open role in the US and Canada that we have read from a company careers page, newest first. Each row opens the role, with a link to the original posting.</p>
      </header>
      <PostingsExplorer initial={initial} initialQuery={{ q, family, country, remote, pay, sort }} />
    </main>
  );
}
