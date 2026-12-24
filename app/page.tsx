import { cookies } from "next/headers";
import { readLook } from "@/lib/look";
import { BoardStats } from "./home/BoardStats";
import { HeroSection } from "./home/Hero";
import { JobsAndCompanies } from "./home/JobsAndCompanies";
import { LongOpenSection, OldJobsShort } from "./home/LongOpen";
import { MosaicSection } from "./home/Mosaic";
import { OldAsNewSection } from "./home/OldAsNew";
import { ShowcaseSection } from "./home/ShowcaseSection";
import { SignalsSection } from "./home/SignalsSection";
import { SnapScroll } from "./home/SnapScroll";

export const dynamic = "force-dynamic";

/**
 * Home. Each section is an async server component that reads D1 itself, so one
 * failing section never blanks the page.
 */
export default async function Home() {
  const look = readLook((await cookies()).get("look")?.value);
  return (
    <main className="a-home" data-snap={look === "pop" || undefined}>
      {look === "pop" ? <SnapScroll /> : null}
      <HeroSection look={look} />
      {look === "pop" ? <MosaicSection /> : <BoardStats look={look} />}
      <SignalsSection />
      {look === "glass" ? <ShowcaseSection /> : null}
      <JobsAndCompanies />
      {/* Lands here on every screen size: phones hide the long section. */}
        <div id="old-jobs" />
        <OldJobsShort />
      <LongOpenSection />
      <OldAsNewSection />
    </main>
  );
}
