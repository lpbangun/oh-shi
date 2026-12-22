import { HeroSection } from "./home/Hero";
import { OverviewSection } from "./home/Overview";
import { RaisesBandSection } from "./home/RaisesBand";
import { TodaySection } from "./home/Today";
import { LongOpenSection } from "./home/LongOpen";
import { HowItWorksSection } from "./home/HowItWorks";

export const dynamic = "force-dynamic";

/**
 * Home = Design A (Framer /astra-tool-fonts). Search and recent raises lead,
 * then today's jobs with the latest signals beside them. Each section is an async server
 * component that reads D1 itself, so one failing section never blanks the page.
 */
export default async function Home() {
  return (
    <main className="a-home">
      <HeroSection />
      <TodaySection />
      <OverviewSection />
      <RaisesBandSection />
      <LongOpenSection />
      <HowItWorksSection />
    </main>
  );
}
