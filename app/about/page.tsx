import { permanentRedirect } from "next/navigation";

// The old methodology page. Our crawlers still name /about in their
// User-Agent, so this address must keep leading to the explanation.
export default function AboutPage() {
  permanentRedirect("/how-it-works");
}
