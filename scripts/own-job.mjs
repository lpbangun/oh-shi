/** The ingest token on a public read: the visitor limits and the daily stop of the site then let this job pass.
 * @returns {Record<string, string>} */
export function ownJob(token = process.env.OH_SHI_INGEST_TOKEN) {
  return token?.trim() ? { Authorization: `Bearer ${token.trim()}` } : {};
}
