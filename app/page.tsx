import { HeroSection } from "./home/Hero";
import { OverviewSection } from "./home/Overview";
import { RaisesBandSection } from "./home/RaisesBand";
import { PostingsSection } from "./home/Postings";
import { LongOpenSection } from "./home/LongOpen";
import { HowItWorksSection } from "./home/HowItWorks";

export const dynamic = "force-dynamic";

/**
 * Home = Design A (Framer /astra-tool-fonts). It leads with people who said they
 * are hiring; the search headline returns when nobody did in the last 14 days. Each section is an async server
 * component that reads D1 itself, so one failing section never blanks the page.
 */
export default async function Home() {
  return (
    <main className="a-home">
      <HeroSection />
      <OverviewSection />
      <RaisesBandSection />
      <PostingsSection />
      <LongOpenSection />
      <HowItWorksSection />
    </main>
  );
}
