/** Shared by the two scripts: talks to /api/internal/site-shots. */
const base = (process.env.OH_SHI_BASE_URL || "").replace(/\/$/, ""), token = process.env.OH_SHI_INGEST_TOKEN || "";
if (!base || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");

export async function api(path = "", body) {
  const response = await fetch(`${base}/api/internal/site-shots${path}`, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "OH-SHI-Site-Shots/1.0" },
  });
  if (!response.ok) throw new Error(`site-shots ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return response.json();
}
export const send = (domain, image, takenAt = new Date().toISOString()) => api("", { domain, type: "image/webp", image, takenAt });
