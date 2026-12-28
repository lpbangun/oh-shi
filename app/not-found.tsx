import Link from "@/app/components/SiteLink";

export default function NotFound() {
  return (
    <main className="a-wrap" style={{ paddingBlock: 96 }}>
      <h1 className="a-h1">This page is not here</h1>
      <p className="a-lede" style={{ marginTop: 16 }}>The job can be closed, or the company can have a new address on this site.</p>
      <p style={{ marginTop: 24, display: "flex", gap: 16, alignItems: "center" }}>
        <Link href="/postings" className="a-btn">Search all postings</Link>
        <Link href="/" className="a-link">Go to the home page</Link>
      </p>
    </main>
  );
}
