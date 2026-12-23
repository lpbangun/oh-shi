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

/** The listed place a reader or an agent means, or null for any other text. */
export function findPlace(value: string | null | undefined): Place | null {
  const text = (value || "").trim().toLowerCase();
  if (!text) return null;
  return PLACES.find((place) => place.label.toLowerCase() === text || place.aliases?.includes(text)) || null;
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
