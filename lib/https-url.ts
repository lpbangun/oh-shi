/** True only for a string URL that uses https. */
export function httpsUrl(value: unknown) {
  try { return typeof value === "string" && new URL(value).protocol === "https:"; } catch { return false; }
}
