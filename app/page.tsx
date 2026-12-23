import { cookies } from "next/headers";
import { readLook } from "@/lib/look";
import { BoardStats } from "./home/BoardStats";
import { HeroSection } from "./home/Hero";
import { JobsAndCompanies } from "./home/JobsAndCompanies";
import { LongOpenSection } from "./home/LongOpen";
import { MosaicSection } from "./home/Mosaic";
import { ShowcaseSection } from "./home/ShowcaseSection";
import { SignalsSection } from "./home/SignalsSection";

export const dynamic = "force-dynamic";

/**
 * Home. Each section is an async server component that reads D1 itself, so one
 * failing section never blanks the page.
 */
export default async function Home() {
  const look = readLook((await cookies()).get("look")?.value);
  return (
    <main className="a-home">
      <HeroSection look={look} />
      {look === "glass" ? <ShowcaseSection /> : null}
      {look === "pop" ? <MosaicSection /> : <BoardStats look={look} />}
      <SignalsSection look={look} />
      <JobsAndCompanies />
      <LongOpenSection />
    </main>
  );
}
