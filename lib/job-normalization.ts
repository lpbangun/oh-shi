export type CanonicalJobInput = {
  title: string;
  department?: string;
  location?: string;
  isRemote?: boolean | null;
  descriptionPlain?: string;
  address?: { postalAddress?: { addressCountry?: string } };
};

export const ROLE_FAMILIES = [
  "People operations",
  "GTM",
  "Operations",
  "Data and research",
  "Engineering",
  "Product",
  "Other",
] as const;

export type RoleFamily = (typeof ROLE_FAMILIES)[number];

export const ROLE_FAMILY_ALIASES: Readonly<Record<string, RoleFamily>> = {
  people: "People operations",
  people_operations: "People operations",
  human_resources: "People operations",
  hr: "People operations",
  recruiter: "People operations",
  recruiting: "People operations",
  talent: "People operations",
  workplace: "People operations",
  gtm: "GTM",
  go_to_market: "GTM",
  sales: "GTM",
  marketing: "GTM",
  growth: "GTM",
  revenue: "GTM",
  operations: "Operations",
  ops: "Operations",
  chief_of_staff: "Operations",
  data: "Data and research",
  data_research: "Data and research",
  data_and_research: "Data and research",
  research: "Data and research",
  scientist: "Data and research",
  analytics: "Data and research",
  analyst: "Data and research",
  engineering: "Engineering",
  engineer: "Engineering",
  developer: "Engineering",
  dev: "Engineering",
  software: "Engineering",
  product: "Product",
  designer: "Product",
  design: "Product",
  other: "Other",
};

export function normalizeRoleFamily(value: string): RoleFamily | null {
  const trimmed = value.trim();
  const canonical = ROLE_FAMILIES.find(
    (family) => family.toLowerCase() === trimmed.toLowerCase()
  );
  if (canonical) return canonical;
  const slug = trimmed.toLowerCase().replace(/[\s-]+/g, "_");
  return ROLE_FAMILY_ALIASES[slug] || null;
}

export type Country = "us" | "ca";

const US_NAME =
  /\b(?:[Uu]nited [Ss]tates|UNITED STATES|USA?|usa|[Uu]s only)\b|\bU\.S\.|\b[Rr]emote[\s(/-]+us\b/;
const US_PLACE =
  /\b(?:new york|nyc|dc|san francisco|bay area|washington(?:,? dc)?|boston|seattle|austin|los angeles|chicago|denver|atlanta|miami|portland|philadelphia|palo alto|mountain view|brooklyn|menlo park|redwood city|san mateo|san diego|sunnyvale|santa clara|cupertino|berkeley|oakland|dallas|houston|phoenix|nashville|raleigh|salt lake city|pittsburgh|detroit|minneapolis|indianapolis|boulder|las vegas|tampa|orlando)\b/i;
// Georgia is left out because it is also a country.
const US_STATE =
  /\b(?:alabama|alaska|arizona|arkansas|(?<!baja )california|colorado|connecticut|delaware|florida|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|west virginia|wisconsin|wyoming)\b/i;
// "City, ST". DE, IN, ID, AR and MT are left out: boards also use them as the
// country codes of Germany, India, Indonesia, Argentina and Malta.
const US_STATE_CODE =
  /,\s*(?:A[LKZ]|C[AOT]|DC|FL|GA|HI|I[AL]|K[SY]|LA|M[ADEINOS]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/;

const CANADA_PLACE =
  /\b(?:canada|canadian|toronto|vancouver|montr[eé]al|ottawa|calgary|edmonton|waterloo|kitchener|winnipeg|halifax|mississauga|burnaby|guelph|markham|saskatoon|gatineau|kelowna|fredericton|victoria,?\s*bc|ontario|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick)\b|\bqu[eé]bec/i;
// NL, PE and SK are left out: they are also the Netherlands, Peru and Slovakia.
const CANADA_PROVINCE_CODE = /,\s*(?:ON|BC|QC|AB|MB|NS|NB)\b/;
// "Toronto, ON, CA": here CA is the country, not California.
const CANADA_COUNTRY_CODE =
  /(\b(?:toronto|vancouver|montr[eé]al|ottawa|calgary|edmonton|waterloo|kitchener|winnipeg|halifax|mississauga|burnaby|guelph|qu[eé]bec|british columbia|alberta|manitoba|saskatchewan|nova scotia|new brunswick)|,\s*(?:ontario|ON|BC|QC|AB|MB|NS|NB)),\s*CA\b/gi;
// Canadian names that are also US cities: "Vancouver, WA", "Ontario, CA".
const US_NAMESAKE =
  /\b(?:vancouver,\s*(?:WA|washington)|ontario,\s*(?:CA|california)|waterloo,\s*(?:IA|iowa|IL|illinois)|(?:vancouver|waterloo|ontario|halifax),\s*(?:united states|USA?))\b/gi;

const NORTH_AMERICA = /\b(?:north america|americas|amer)\b/i;
const NON_NORTH_AMERICA_SIGNAL =
  /\b(?:uae|dubai|abu dhabi|emea|apac|latam|europe|european|uk|united kingdom|london|ireland|germany|berlin|france|paris|spain|netherlands|amsterdam|poland|india|bangalore|bengaluru|singapore|japan|tokyo|australia|sydney|brazil|(?<!new )mexico|argentina|colombia|philippines|israel|tel aviv|korea|china|hong kong|taiwan|nigeria|kenya|south africa|saudi|qatar)\b/i;
const NON_NORTH_AMERICA_CITY =
  /\b(?:bogot[aá]|medell[ií]n|cali|haifa|herzliya|jerusalem|casablanca|rabat|tunis|chi[sș]in[aă]u|panama city|vientiane|macau)(?![a-z])/i;

/** The countries we cover (US, Canada) that a location text names. */
export function locationCountries(value: string | null | undefined): Set<Country> {
  const found = new Set<Country>();
  for (const part of (value || "").slice(0, 2_000).replace(/\s+/g, " ").split(/[;|/•]| or /i)) {
    const before = found.size;
    let place = part.replace(CANADA_COUNTRY_CODE, "$1, Canada");
    const withoutNamesakes = place.replace(US_NAMESAKE, " ");
    if (withoutNamesakes !== place) found.add("us");
    place = withoutNamesakes;
    if (CANADA_PLACE.test(place) || CANADA_PROVINCE_CODE.test(place)) found.add("ca");
    if (US_NAME.test(place) || US_PLACE.test(place) || US_STATE.test(place)) found.add("us");
    else if (
      US_STATE_CODE.test(place) &&
      !NON_NORTH_AMERICA_SIGNAL.test(place) &&
      !NON_NORTH_AMERICA_CITY.test(place)
    ) found.add("us");
    // A region word counts only when the place names no country itself:
    // "Remote, New York, United States, AMER" is a US role.
    const named = found.size > before || CANADA_PLACE.test(place) || US_NAME.test(place) ||
      US_PLACE.test(place) || US_STATE.test(place) || US_STATE_CODE.test(place);
    if (!named && NORTH_AMERICA.test(place) && /\bremote\b/i.test(place)) {
      found.add("us").add("ca");
    }
  }
  // "North America | San Francisco" is a San Francisco role on a regional team.
  if (!found.size && NORTH_AMERICA.test(value || "")) found.add("us").add("ca");
  return found;
}

/** US or Canada from a country name or ISO code, else null. */
export function countryFromName(value: string | null | undefined): Country | null {
  const name = (value || "").trim();
  if (/^(?:united states(?: of america)?|usa?|u\.s\.a?\.?)$/i.test(name)) return "us";
  if (/^(?:canada|can?)$/i.test(name)) return "ca";
  return null;
}

const BARE_REMOTE = /^(?:remote(?:[\s,/-]+(?:global|worldwide))?|global|worldwide|anywhere)$/i;

export type JobPlace = { label: string; country?: string };

/**
 * One location text for a job with several offices. The first office stays as
 * the board wrote it. Another office is added only when it brings in a covered
 * country that is not there yet, so a "New York" role that is also open in
 * Toronto reads "New York; Toronto". A country that only the board's structured
 * field gives is written out ("Guelph" becomes "Guelph, Canada").
 */
export function northAmericaLocation(places: JobPlace[]) {
  const named = places.filter((place) => place.label || place.country).map((place) => {
    const country = countryFromName(place.country);
    if (!country || locationCountries(place.label).has(country)) return place.label;
    return [place.label, country === "ca" ? "Canada" : "United States"].filter(Boolean).join(", ");
  });
  const kept: string[] = [];
  const covered = new Set<Country>();
  named.forEach((label, index) => {
    const added = [...locationCountries(label)].filter((country) => !covered.has(country));
    if (!added.length && !(index === 0 && BARE_REMOTE.test(label))) return;
    added.forEach((country) => covered.add(country));
    kept.push(label);
  });
  return kept.length ? kept.join("; ") : named[0] || "";
}

export function isUsEligible(job: CanonicalJobInput) {
  const country = (job.address?.postalAddress?.addressCountry || "").trim();
  const location = (job.location || "").trim();
  if (countryFromName(country) === "us" || locationCountries(location).has("us")) return true;
  if (country && !/^(?:worldwide|global|anywhere)$/i.test(country)) return false;
  if (job.isRemote !== true) return false;
  // A bare "Remote" role whose title names another country or region
  // ("Head of Compliance (UAE)", "Sales, EMEA") is not open to US workers.
  if (NON_NORTH_AMERICA_SIGNAL.test(job.title || "")) return false;
  // A bare/global remote designation is US-eligible. A location naming another
  // country is not treated as US evidence merely because the role is remote.
  return !location || BARE_REMOTE.test(location);
}

export function isCanadaEligible(job: CanonicalJobInput) {
  return countryFromName(job.address?.postalAddress?.addressCountry) === "ca" ||
    locationCountries(job.location).has("ca");
}

/**
 * OH SHI covers the US and Canada. A role is kept when it is in the US,
 * remote for US workers, or in (or remote for) Canada.
 */
export function isNorthAmericaEligible(job: CanonicalJobInput) {
  return isUsEligible(job) || isCanadaEligible(job);
}

export type JobMarket =
  | "us" | "remote_us" | "canada" | "remote_canada" | "us_and_canada" | "remote" | "other";

/** Market label derived from stored location text and remote status. */
export function jobMarket(job: { location?: string | null; remoteStatus?: string | null }): JobMarket {
  const location = (job.location || "").trim();
  const remote = /remote/i.test(`${location} ${job.remoteStatus || ""}`);
  const countries = locationCountries(location);
  if (countries.size === 2) return "us_and_canada";
  if (countries.has("us")) return remote ? "remote_us" : "us";
  if (countries.has("ca")) return remote ? "remote_canada" : "canada";
  if (remote && (!location || BARE_REMOTE.test(location))) return "remote";
  return "other";
}

/** Values of the country filter. A role open in both countries matches both. */
export const COUNTRY_FILTERS = ["us", "ca", "not_stated"] as const;
export type CountryFilter = (typeof COUNTRY_FILTERS)[number];

export function matchesCountryFilter(location: string | null | undefined, filter: CountryFilter) {
  const countries = locationCountries(location);
  return filter === "not_stated" ? countries.size === 0 : countries.has(filter);
}

/** The country mark on a job: "US", "Canada", "US + Canada", or null. */
export function countryMark(location: string | null | undefined) {
  const countries = locationCountries(location);
  if (countries.size === 2) return "US + Canada";
  return countries.has("ca") ? "Canada" : countries.has("us") ? "US" : null;
}

export function classifyRole(title: string, department = "") {
  const text = `${title} ${department}`.toLowerCase();
  if (/people|talent|recruit|human resources|\bhr\b|workplace/.test(text)) {
    return "People operations";
  }
  if (/sales|growth|gtm|marketing|capture|revenue/.test(text)) return "GTM";
  if (/operations|chief of staff|strategy/.test(text)) return "Operations";
  if (/research|scient|eval|data|biostat/.test(text)) return "Data and research";
  if (/engineer|developer|technical|software/.test(text)) return "Engineering";
  if (/product|design/.test(text)) return "Product";
  return "Other";
}

export function summarizeCanonicalJob(job: CanonicalJobInput) {
  const description = normalizeCanonicalJobDescription(job);
  return description ? description.slice(0, 220) : `Canonical posting for ${job.title}.`;
}

export function normalizeCanonicalJobDescription(job: CanonicalJobInput) {
  return (job.descriptionPlain || "").replace(/\s+/g, " ").trim();
}

/**
 * Keep the last stored posting body when a later complete snapshot omits it.
 * Ashby, Greenhouse, and Lever completeness checks do not require description
 * fields, so an empty body must not wipe previously verified text.
 */
export function retainCanonicalPostingBody<T extends {
  description: string | null;
  summary: string;
}>(
  incoming: T,
  existing?: { description?: string | null; summary?: string } | null
): T {
  if ((incoming.description || "").trim()) return incoming;
  const storedDescription = existing?.description ?? "";
  if (!storedDescription.trim()) return incoming;
  return {
    ...incoming,
    description: storedDescription,
    summary: existing?.summary || incoming.summary,
  };
}
