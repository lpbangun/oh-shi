import { env } from "cloudflare:workers";
import { getNewPostings } from "@/lib/home/new-postings";
import { tickerItems } from "@/lib/home/signal-feed";
import { HomeBar } from "./HomeBar";
import { loadSignals } from "./SignalsSection";

/** The bar on every page: the name, the running line and four links. */
export async function SiteBar() {
  const [jobs, signals] = await Promise.all([getNewPostings(env.DB).catch(() => null), loadSignals().catch(() => null)]);
  return <HomeBar served={new Date().getTime()} items={tickerItems(jobs?.week ?? [], signals ? [...signals.unposted, ...signals.others] : [], signals?.fresh.raises ?? [])} />;
}
