import { env } from "cloudflare:workers";
import { getNewPostings } from "@/lib/home/new-postings";
import { tickerItems } from "@/lib/home/signal-feed";
import { HeroSection, type Look } from "./home/Hero";
import { HomeBar } from "./home/HomeBar";
import { JobsAndCompanies } from "./home/JobsAndCompanies";
import { loadSignals, SignalsSection } from "./home/SignalsSection";
import { MosaicSection } from "./home/Mosaic";
import { KeyFigures, OverviewSection } from "./home/Overview";
import { LongOpenSection } from "./home/LongOpen";
import { HowItWorksSection } from "./home/HowItWorks";
import "./home/pop.css";

export const dynamic = "force-dynamic";

async function Bar({ joined }: { joined: boolean }) {
  const [jobs, signals] = await Promise.all([getNewPostings(env.DB).catch(() => null), loadSignals()]);
  return <HomeBar joined={joined} items={tickerItems(jobs?.week ?? [], [...signals.unposted, ...signals.others], signals.fresh.raises, new Date())} />;
}

/**
 * Home. Each section is an async server component that reads D1 itself, so one
 * failing section never blanks the page.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ look?: string }> }) {
  // Temporary: ?look=pop shows the colour version until one is chosen.
  const look: Look = (await searchParams).look === "pop" ? "pop" : "wall";
  return (
    <>
      <Bar joined={look === "pop"} />
      <main className="a-home">
        <HeroSection look={look} />
        {look === "pop" ? <><MosaicSection /><SignalsSection look={look} /></> : <><KeyFigures /><SignalsSection look={look} /><OverviewSection /></>}
        <JobsAndCompanies />
        <LongOpenSection />
        <HowItWorksSection />
      </main>
    </>
  );
}
