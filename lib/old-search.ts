const OLD_SEARCH_KEYS = ["q", "status", "sector", "role_family", "location", "company", "investor", "provider", "new", "sort"];

/** The old home page held its job search in the address; that list is /postings now. */
export function oldSearchTarget(url: URL): string | null {
  if (url.pathname !== "/" || !OLD_SEARCH_KEYS.some((key) => url.searchParams.has(key))) return null;
  const params = new URLSearchParams(url.searchParams);
  params.delete("page"); // Pages had another size.
  return `/postings?${params}`;
}
