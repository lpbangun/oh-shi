/**
 * Hosts whose terms do not allow our automated reading. The company's own site often redirects
 * or links to them, so the block must cover plain requests, redirects and the browser.
 */
const NOT_READ = ["ycombinator.com", "workatastartup.com"];

export function isNotReadHost(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return NOT_READ.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** For Chrome: these names do not resolve, so a redirect or a script cannot open them either. */
export const NOT_READ_CHROME_ARGS = [
  `--host-resolver-rules=${NOT_READ.flatMap((domain) => [`MAP ${domain} ~NOTFOUND`, `MAP *.${domain} ~NOTFOUND`]).join(", ")}`,
];

/** A fetch that refuses these hosts, also after a redirect. */
export function withoutNotReadHosts(fetcher: typeof fetch = fetch): typeof fetch {
  const refuse = (url: string) => {
    if (isNotReadHost(new URL(url).hostname)) throw new Error(`${new URL(url).hostname} is not read: its terms do not allow it`);
  };
  return (async (input: string | URL | Request, init?: RequestInit) => {
    let url = input instanceof Request ? input.url : String(input);
    refuse(url);
    const mode = init?.redirect ?? (input instanceof Request ? input.redirect : "follow");
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // Only plain reads are followed here; a caller that handles redirects itself comes back for each address.
    if (mode !== "follow" || input instanceof Request || !["GET", "HEAD"].includes(method)) return fetcher(input, init);
    for (let hop = 0; hop <= 10; hop += 1) {
      const response = await fetcher(url, { ...init, redirect: "manual" });
      const target = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!target) return response;
      await response.body?.cancel();
      url = new URL(target, url).href;
      refuse(url);
    }
    throw new Error("too many redirects");
  }) as typeof fetch;
}
