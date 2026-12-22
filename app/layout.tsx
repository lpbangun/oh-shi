import type { Metadata } from "next";
import { IBM_Plex_Mono, Public_Sans, Schibsted_Grotesk } from "next/font/google";
import { headers } from "next/headers";
import Link from "next/link";
import "./globals.css";
import "./design-a.css";

const schibsted = Schibsted_Grotesk({ variable: "--font-schibsted", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const publicSans = Public_Sans({ variable: "--font-public", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });


export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const host = h.get("x-forwarded-host") || h.get("host") || "localhost:3000";
  const protocol = h.get("x-forwarded-proto") || (host.startsWith("localhost") ? "http" : "https");
  const origin = `${protocol}://${host}`;
  const title = "OH SHI - Startup Hiring Intelligence";
  const description = "Operational Headquarters for Startup Hiring Intelligence. Verified startup jobs, directional hiring momentum, and evidence confidence from canonical career sources rechecked every 8 hours to 7 days depending on activity.";
  return {
    metadataBase: new URL(origin),
    title,
    description,
    icons: {
      icon: [{ url: "/favicon.png", type: "image/png", sizes: "512x512" }],
      shortcut: "/favicon.png",
      apple: [{ url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
    },
    openGraph: { title, description, type: "website", url: origin, images: [{ url: `${origin}/og.png`, width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, description, images: [`${origin}/og.png`] },
  };
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme="light" className={`${schibsted.variable} ${publicSans.variable} ${plexMono.variable}`} suppressHydrationWarning>
      <body>
        <header className="a-header">
          <div className="a-wrap">
            <Link href="/" className="a-wordmark" aria-label="OH SHI home">OH SHI</Link>
            <nav className="a-nav" aria-label="Primary navigation">
              <Link href="/postings" className="a-nav-opt">Postings</Link>
              <Link href="/#signals" className="a-nav-opt">Signals</Link>
              <Link href="/#companies" className="a-nav-opt">Companies</Link>
              <Link href="/raises">Raises</Link>
              <Link href="/#long-open" className="a-nav-opt">Long-open roles</Link>
              <Link href="/how-it-works" className="a-nav-opt">How it works</Link>
              <Link href="/connect" className="a-nav-phone">Connect your agent</Link>
            </nav>
            <div className="a-header-end">
            <a
              className="a-header-spacer a-small"
              href="https://github.com/lpbangun/oh-shi"
              target="_blank"
              rel="noreferrer"
              aria-label="OH SHI on GitHub"
            >
              GitHub
            </a>
            <Link href="/connect" className="a-btn a-header-cta">Connect your agent</Link>
            </div>
          </div>
        </header>

        {children}

        <footer className="a-footer">
          <div className="a-wrap">
            <div>
              <span className="a-wordmark">OH SHI</span>
              <nav aria-label="Footer">
                <Link href="/postings">Postings</Link>
                <Link href="/#signals">Signals</Link>
                <Link href="/#companies">Companies</Link>
                <Link href="/raises">Raises</Link>
                <Link href="/#long-open">Long-open roles</Link>
                <Link href="/connect">Connect your agent</Link>
                <Link href="/api/v1/intelligence">API</Link>
                <Link href="/llms.txt">llms.txt</Link>
                <Link href="/how-it-works">How it works</Link>
              </nav>
            </div>
            <p className="a-note">
              Every role is read from the company&apos;s own job board or its Y Combinator jobs page · United States and Canada ·{" "}
              <Link href="/api/v1/raises">raises.json</Link> · <Link href="/exports/jobs.jsonl">jobs.jsonl</Link>
            </p>
            <p className="a-legal">
              Software MIT, project-owned data CC BY 4.0. Company names and logos are trademarks of their owners, shown to identify the employer whose posting we link to; nothing here is an endorsement by or affiliation with them. Job descriptions remain with their owners.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
