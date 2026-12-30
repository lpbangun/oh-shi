import { BeforeYouApply } from "./home/BeforeYouApply";
import { HeroSection } from "./home/Hero";
import { JobsAndCompanies } from "./home/JobsAndCompanies";
import { MosaicSection } from "./home/Mosaic";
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
      <BeforeYouApply />
    </main>
  );
}
