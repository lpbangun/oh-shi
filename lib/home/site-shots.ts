/** Pictures of company home pages, by domain. A company without one gets its logo instead. */
const SHOTS = new Set([
  "airfieldbio.com", "antaresindustries.com", "buildcanada.com", "canadaspends.com", "cognition.ai", "cyera.com", "exa.ai", "fin.com",
  "fivetran.com", "flexport.com", "hadrian.co", "harvey.ai", "odysaviation.com", "onebrief.com", "orionsleep.com", "pave.com", "polyphron.com",
  "posthog.com", "regentcraft.com", "reve.com", "rogo.ai", "runlayer.com", "serval.com", "skydio.com", "starcloud.com",
  "alpaca.markets", "gusto.com", "helionenergy.com", "hightouch.com", "inversionspace.com", "ramp.com", "supabase.com",
]);

export const siteShot = (domain: string | null | undefined) => (domain && SHOTS.has(domain) ? `/site-shots/${domain}.webp` : null);
