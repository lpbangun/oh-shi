import { env } from "cloudflare:workers";
import { getNewPostings } from "@/lib/home/new-postings";
import { tickerItems } from "@/lib/home/signal-feed";
import { HeroSection, type Look } from "./home/Hero";
import { loadSignals, SignalsSection } from "./home/SignalsSection";
import { NewJobsSection } from "./home/NewJobs";
import { Ticker } from "./home/Ticker";
import { OverviewSection } from "./home/Overview";
import { RaisesBandSection } from "./home/RaisesBand";
import { LongOpenSection } from "./home/LongOpen";
import { HowItWorksSection } from "./home/HowItWorks";

export const dynamic = "force-dynamic";

async function TickerSection() {
  const [jobs, signals] = await Promise.all([getNewPostings(env.DB).catch(() => null), loadSignals()]);
  const items = tickerItems(jobs?.week ?? [], [...signals.unposted, ...signals.others], signals.fresh.raises, new Date());
  return items.length ? <Ticker items={items} /> : null;
}

/**
 * Home: the latest updates run at the top, then search, the signals, today's
 * jobs and the market figures. Each section is an async server component that
 * reads D1 itself, so one failing section never blanks the page.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ look?: string }> }) {
  // Temporary: ?look=wall shows the second direction until one is chosen.
  const look: Look = (await searchParams).look === "wall" ? "wall" : "desk";
  return (
    <main className="a-home">
      <TickerSection />
      <HeroSection look={look} />
      <SignalsSection look={look} />
      <NewJobsSection />
      <OverviewSection />
      <RaisesBandSection />
      <LongOpenSection />
      <HowItWorksSection />
    </main>
  );
}
