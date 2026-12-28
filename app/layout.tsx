import type { Metadata } from "next";
import { IBM_Plex_Mono, Public_Sans, Schibsted_Grotesk } from "next/font/google";
import { headers } from "next/headers";
import Link from "@/app/components/SiteLink";
import { Suspense } from "react";
import { siteOrigin } from "@/lib/connect-agent";
import { pageMeta } from "@/lib/page-meta";
import "./globals.css";
import { SiteBar } from "./home/SiteBar";
import "./design-a.css";
import "./looks.css";

const schibsted = Schibsted_Grotesk({ variable: "--font-schibsted", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const publicSans = Public_Sans({ variable: "--font-public", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const hostName = h.get("x-forwarded-host") || h.get("host") || "localhost:3000";
  const protocol = h.get("x-forwarded-proto") || (hostName.startsWith("localhost") ? "http" : "https");
  return {
    metadataBase: new URL(siteOrigin(`${protocol}://${hostName}`)),
    ...pageMeta({
      title: "OH SHI: startup jobs and hiring signals",
      description: "Open jobs at startups in the US and Canada, read from the companies' own job boards, with the raises and signals behind them.",
      path: "/",
    }),
    alternates: undefined, // Each page names its own address.
    icons: {
      icon: [{ url: "/favicon.png", type: "image/png", sizes: "512x512" }],
      shortcut: "/favicon.png",
      apple: [{ url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
    },
  };
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" data-theme="light" data-look="pop" className={`${schibsted.variable} ${publicSans.variable} ${plexMono.variable}`} suppressHydrationWarning>
      <body>
        <Suspense fallback={null}><SiteBar /></Suspense>

        {children}

        <footer className="a-footer">
          <div className="a-wrap">
            <div>
              <span className="a-wordmark">OH SHI</span>
              <nav aria-label="Footer">
                <Link href="/postings">Postings</Link>
                <Link href="/companies">Companies</Link>
                <Link href="/raises">Raises</Link>
                <Link href="/#old-jobs">Long-open roles</Link>
                <Link href="/connect">Connect your agent</Link>
                <Link href="/api/v1/intelligence">API</Link>
                <Link href="/llms.txt">llms.txt</Link>
                <Link href="/how-it-works">How it works</Link>
                <Link href="/privacy">Privacy</Link>
                <Link href="/terms">Terms</Link>
                <Link href="/removal">Removal</Link>
              </nav>
            </div>
            <p className="a-note">
              Every role is read from the company&apos;s own job board or its Y Combinator jobs page · United States and Canada ·{" "}
              <Link href="/api/v1/raises">raises.json</Link> · <Link href="/exports/jobs.jsonl">jobs.jsonl</Link>
            </p>
            <p className="a-legal">
              Software MIT, project-owned data CC BY 4.0; the license does not cover names or other details of people. Company names and logos are trademarks of their owners, shown to identify the employer whose posting we link to; nothing here is an endorsement by or affiliation with them. Job descriptions remain with their owners.
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
