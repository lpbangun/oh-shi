import type { Metadata } from "next";
import { Hanken_Grotesk, Host_Grotesk, IBM_Plex_Mono, Newsreader, Public_Sans, Schibsted_Grotesk } from "next/font/google";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";
import { pageMeta } from "@/lib/page-meta";
import "./globals.css";
import { SiteBar } from "./home/SiteBar";
import { readLook } from "@/lib/look";
import "./design-a.css";
import "./looks.css";

const schibsted = Schibsted_Grotesk({ variable: "--font-schibsted", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const publicSans = Public_Sans({ variable: "--font-public", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const plexMono = IBM_Plex_Mono({ variable: "--font-plex-mono", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const newsreader = Newsreader({ variable: "--font-newsreader", subsets: ["latin"], weight: ["400", "500"], preload: false });
const hanken = Hanken_Grotesk({ variable: "--font-hanken", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });
const host = Host_Grotesk({ variable: "--font-host", subsets: ["latin"], weight: ["400", "500", "600"], preload: false });

export async function generateMetadata(): Promise<Metadata> {
  const h = await headers();
  const hostName = h.get("x-forwarded-host") || h.get("host") || "localhost:3000";
  const protocol = h.get("x-forwarded-proto") || (hostName.startsWith("localhost") ? "http" : "https");
  const origin = `${protocol}://${hostName}`;
  return {
    metadataBase: new URL(origin),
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

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const look = readLook((await cookies()).get("look")?.value);
  return (
    <html lang="en" data-theme="light" data-look={look === "pop" ? "pop" : "board"} data-light={look === "pop" ? undefined : look} className={`${newsreader.variable} ${hanken.variable} ${host.variable} ${schibsted.variable} ${publicSans.variable} ${plexMono.variable}`} suppressHydrationWarning>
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
