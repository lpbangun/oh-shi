import { env } from "cloudflare:workers";
import { getShowcase, type ShowcaseCompany } from "@/lib/home/company-list";
import { Showcase } from "./Showcase";

export async function ShowcaseSection() {
  const companies = await getShowcase(env.DB).catch((error): ShowcaseCompany[] => { console.error("showcase failed", error); return []; });
  if (companies.length < 5) return null;
  return (
    <section className="scs" aria-labelledby="sc-title">
      <div className="a-wrap">
        <h2 className="a-h2 two-tone" id="sc-title">Look inside the companies. <span>Point at one to see its open roles and its latest raise.</span></h2>
      </div>
      <Showcase companies={companies} />
    </section>
  );
}
