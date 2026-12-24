import { HeroSection } from "./home/Hero";
import { JobsAndCompanies } from "./home/JobsAndCompanies";
import { LongOpenSection, OldJobsShort } from "./home/LongOpen";
import { MosaicSection } from "./home/Mosaic";
import { OldAsNewSection } from "./home/OldAsNew";
import { SignalsSection } from "./home/SignalsSection";
import { SnapScroll } from "./home/SnapScroll";

export const dynamic = "force-dynamic";

/**
 * Home. Each section is an async server component that reads D1 itself, so one
 * failing section never blanks the page.
 */
export default function Home() {
  return (
    <main className="a-home" data-snap>
      <SnapScroll />
      <HeroSection />
      <MosaicSection />
      <SignalsSection />
      <JobsAndCompanies />
      {/* Lands here on every screen size: phones hide the long section. */}
      <div id="old-jobs" />
      <OldJobsShort />
      <LongOpenSection />
      <OldAsNewSection />
    </main>
  );
}
