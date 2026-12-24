/**
 * Places a reader can pick in the job filter. Boards write one city in many
 * ways ("NYC", "New York, NY (HQ)", "USA - New York"), so each place has one
 * pattern that is matched against the stored location text.
 */
export type Place = { label: string; pattern: RegExp; aliases?: string[] };

const BAY_AREA = /\bbay area\b|san francisco|\bsf\b|oakland|berkeley|emeryville|alameda|san jose|palo alto|menlo park|mountain view|sunnyvale|santa clara|cupertino|redwood city|san mateo|foster city|burlingame|san bruno|san carlos|fremont|hayward|silicon valley/i;

export const PLACES: Place[] = [
  { label: "San Francisco", pattern: /san francisco|\bsf\b/i, aliases: ["sf", "san fran"] },
  { label: "Bay Area", pattern: BAY_AREA, aliases: ["sf bay area", "san francisco bay area", "silicon valley"] },
  { label: "New York", pattern: /new york|\bnyc\b|(?:^|[/|;]\s*)ny\b|brooklyn|manhattan/i, aliases: ["nyc", "ny", "new york city"] },
  { label: "Los Angeles", pattern: /los angeles|\bla\b(?=\s*(?:$|[,;|/(-]))|playa vista/i, aliases: ["la"] },
  { label: "Seattle", pattern: /seattle/i },
  { label: "Boston", pattern: /boston|cambridge,? (?:ma\b|massachusetts)/i },
  { label: "Austin", pattern: /austin/i, aliases: ["atx"] },
  { label: "Chicago", pattern: /chicago/i },
  { label: "Denver", pattern: /denver/i },
  { label: "Boulder", pattern: /boulder/i },
  { label: "Washington, DC", pattern: /washington,? d\.?c\b|\bdc\b/i, aliases: ["dc", "washington dc", "washington d.c.", "washington, d.c."] },
  { label: "Atlanta", pattern: /atlanta/i },
  { label: "Miami", pattern: /miami/i },
  { label: "San Diego", pattern: /san diego/i },
  { label: "Dallas", pattern: /dallas/i },
  { label: "Houston", pattern: /houston/i },
  { label: "Philadelphia", pattern: /philadelphia/i, aliases: ["philly"] },
  { label: "Pittsburgh", pattern: /pittsburgh/i },
  { label: "Nashville", pattern: /nashville/i },
  { label: "Raleigh", pattern: /raleigh/i },
  { label: "Salt Lake City", pattern: /salt lake/i, aliases: ["slc"] },
  { label: "Phoenix", pattern: /phoenix/i },
  { label: "Detroit", pattern: /detroit/i },
  { label: "Minneapolis", pattern: /minneapolis/i },
  { label: "Toronto", pattern: /toronto/i },
  { label: "Vancouver", pattern: /vancouver(?!,? wa)/i },
  { label: "Montreal", pattern: /montr[eé]al/i, aliases: ["montréal"] },
  { label: "Ottawa", pattern: /ottawa/i },
  { label: "Calgary", pattern: /calgary/i },
  { label: "Waterloo", pattern: /waterloo/i },
];

const cityPattern = (names: string[]) => PLACES.filter((place) => names.includes(place.label)).map((place) => place.pattern.source).join("|");
const region = (label: string, code: string | null, cities: string[] = [], aliases: string[] = []): Place => ({
  label, aliases,
  // "CA" must follow a comma or stand alone: "San Mateo, CA", "CA; NY". "Toronto, CA" means Canada.
  pattern: new RegExp([`\\b${label}\\b`, code && `^(?!.*(?:toronto|vancouver|montr|canada)).*(?:^|[,;|/(-])\\s*${code}\\b`, cityPattern(cities)].filter(Boolean).join("|"), "i"),
});

/** States and provinces that people name in a search. They are not in the filter list, where each job counts per city. */
export const REGIONS: Place[] = [
  { label: "Remote", pattern: /\bremote\b/i },
  region("California", "CA", ["San Francisco", "Bay Area", "Los Angeles", "San Diego"]),
  region("Texas", "TX", ["Austin", "Dallas", "Houston"]),
  region("Massachusetts", "MA", ["Boston"]),
  region("Colorado", "CO", ["Denver", "Boulder"]),
  region("Washington State", "WA", ["Seattle"]),
  region("Illinois", "IL", ["Chicago"]),
  region("Florida", "FL", ["Miami"]),
  region("Georgia", "GA", ["Atlanta"]),
  region("North Carolina", "NC", ["Raleigh"]),
  region("Pennsylvania", "PA", ["Philadelphia", "Pittsburgh"]),
  region("Virginia", "VA"),
  region("Michigan", "MI", ["Detroit"]),
  region("Utah", "UT", ["Salt Lake City"]),
  region("New Jersey", "NJ"),
  region("Ontario", "ON", ["Toronto", "Ottawa", "Waterloo"]),
  region("British Columbia", "BC", ["Vancouver"]),
  region("Quebec", "QC", ["Montreal"], ["québec"]),
];

/** The listed place a reader or an agent means, or null for any other text. */
export function findPlace(value: string | null | undefined): Place | null {
  const text = (value || "").trim().toLowerCase();
  if (!text) return null;
  return [...PLACES, ...REGIONS].find((place) => place.label.toLowerCase() === text || place.aliases?.includes(text)) || null;
}

/** All listed places of "New York or San Francisco"; null when a part is other text. */
export function findPlaces(value: string | null | undefined): Place[] | null {
  const places = (value || "").split(/\s+or\s+|[;|]/i).filter((part) => part.trim()).map(findPlace);
  return places.length && places.every((place) => place !== null) ? places as Place[] : null;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAMES = [...PLACES, ...REGIONS].filter((place) => place.label !== "Remote").flatMap((place) => [place.label, ...(place.aliases || [])].map((name) => ({ name, place })))
  .sort((a, b) => b.name.length - a.name.length);
const PLACE_NAMES = NAMES.map(({ name }) => escaped(name)).join("|");
const PLACE_TEXT = new RegExp(
  `(?<![\\p{L}\\p{N}])(at\\s+|from\\s+)?((?:(?:based\\s+)?in|near|around|within)\\s+(?:the\\s+)?(?:greater\\s+)?)?(${PLACE_NAMES})(?![\\p{L}\\p{N}])(?:\\s+(?:city|area|metro)\\b)?(?:,?\\s+(?:NY|CA|MA|TX|WA|CO|IL|ON|BC|QC|USA|US|Canada)\\b)?`, "giu");

/**
 * Takes the listed places out of a sentence, with or without "in" before them:
 * "GTM engineer New York City". "at Boston Dynamics" stays, because "at" names a company.
 */
export function takePlaces(text: string) {
  const found: string[] = [];
  let rest = text.replace(PLACE_TEXT, (whole: string, at: string | undefined, inside: string | undefined, name: string) => {
    // "la" is also a word; only "LA" or "in la" is the city.
    if (at || (/^la$/i.test(name) && !inside && name !== "LA")) return whole;
    const label = NAMES.find((entry) => entry.name.toLowerCase() === name.toLowerCase())!.place.label;
    if (!found.includes(label)) found.push(label);
    return " \u0000 ";
  });
  // "New York or remote" is one choice of two places; "remote, New York" stays a rule about remote work.
  const orRemote = /\u0000[\s,]*or\s+(?:fully\s+)?remote\b|\bremote\s+or\s+(?:in\s+)?\u0000/i;
  if (orRemote.test(rest)) {
    found.push("Remote");
    rest = rest.replace(orRemote, " \u0000 ");
  }
  return {
    location: found.length ? found.join(" or ") : null,
    text: found.length ? rest.replace(/\u0000(?:[\s,]*(?:or|and|,)?[\s,]*\u0000)*/g, " ").replace(/\s+/g, " ").trim() : text,
  };
}

export type PlaceOption = { label: string; open: number };

/** Open jobs for each listed place, largest first. One job can count in two places. */
export function placeOptions(locations: ReadonlyArray<{ location: string; open: number }>): PlaceOption[] {
  return PLACES
    .map(({ label, pattern }) => ({
      label,
      open: locations.reduce((sum, row) => sum + (pattern.test(row.location) ? row.open : 0), 0),
    }))
    .filter((option) => option.open > 0)
    .sort((a, b) => b.open - a.open || a.label.localeCompare(b.label));
}

const CANADA = new Set(["Toronto", "Vancouver", "Montreal", "Ottawa", "Calgary", "Waterloo"]);

/** The listed cities that a location names, for the country a reader picked. */
export const placesIn = (location: string) => PLACES.filter(({ pattern }) => pattern.test(location)).map(({ label }) => label);
export const placeCountry = (label: string): "us" | "ca" => (CANADA.has(label) ? "ca" : "us");
