/**
 * Client for a Camofox browser server (jo-inc/camofox-browser). Every endpoint
 * path lives in CAMOFOX_ENDPOINTS so a server API change is a one-line fix.
 * Not verified against a live server: check with `FREE_CHECK_DRIVER=camofox`
 * on one URL first (docs/radar.md, "Moving to Camofox on a VPS").
 *
 * Flow: POST /tabs {userId, sessionKey, url} -> {tabId}; then per page
 * POST /tabs/:id/navigate {url}; GET /tabs/:id/snapshot -> accessibility
 * snapshot text; DELETE /tabs/:id when done. One tab is reused per driver.
 */
import type { PageDriver, PageResult } from "./driver";

export const CAMOFOX_ENDPOINTS = {
  createTab: () => "/tabs",
  navigate: (tabId: string) => `/tabs/${encodeURIComponent(tabId)}/navigate`,
  snapshot: (tabId: string) => `/tabs/${encodeURIComponent(tabId)}/snapshot`,
  closeTab: (tabId: string) => `/tabs/${encodeURIComponent(tabId)}`,
} as const;

export type CamofoxConfig = { baseUrl: string; apiKey: string | null; userId: string; sessionKey: string };

export function camofoxConfigFromEnv(env: Record<string, string | undefined>): CamofoxConfig | null {
  const baseUrl = env.CAMOFOX_URL?.trim().replace(/\/+$/, "");
  if (!baseUrl || !/^https?:\/\//.test(baseUrl)) return null;
  return { baseUrl, apiKey: env.CAMOFOX_API_KEY?.trim() || null, userId: env.CAMOFOX_USER_ID?.trim() || "oh-shi-free-check", sessionKey: env.CAMOFOX_SESSION_KEY?.trim() || "free-check" };
}

export class CamofoxDriver implements PageDriver {
  readonly name = "camofox";
  private tabId: string | null = null;
  constructor(private config: CamofoxConfig, private fetcher: typeof fetch = fetch, private timeoutMs = 60_000) {}

  private async call(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { Accept: "application/json, text/plain" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
    const response = await this.fetcher(`${this.config.baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) });
    if (!response.ok) throw new Error(`camofox ${method} ${path} -> HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
    const text = await response.text();
    if ((response.headers.get("content-type") || "").includes("json")) { try { return JSON.parse(text) as Record<string, unknown>; } catch { /* fall through */ } }
    return text;
  }

  async get(url: string): Promise<PageResult> {
    let navigated: Record<string, unknown> | string;
    if (!this.tabId) {
      navigated = await this.call("POST", CAMOFOX_ENDPOINTS.createTab(), { userId: this.config.userId, sessionKey: this.config.sessionKey, url });
      const id = typeof navigated === "object" ? navigated.tabId ?? navigated.id : null;
      if (typeof id !== "string" && typeof id !== "number") throw new Error("camofox: create tab returned no tabId");
      this.tabId = String(id);
    } else {
      navigated = await this.call("POST", CAMOFOX_ENDPOINTS.navigate(this.tabId), { userId: this.config.userId, url });
    }
    const snap = await this.call("GET", CAMOFOX_ENDPOINTS.snapshot(this.tabId));
    const text = typeof snap === "string" ? snap : String(snap.snapshot ?? snap.text ?? snap.content ?? "");
    const meta = typeof snap === "object" ? snap : typeof navigated === "object" ? navigated : {};
    const finalUrl = typeof meta.url === "string" ? meta.url : typeof (navigated as Record<string, unknown>).url === "string" ? String((navigated as Record<string, unknown>).url) : url;
    const status = Number(meta.status) || 200;
    return { status, finalUrl, html: text, text };
  }

  async close() {
    if (!this.tabId) return;
    const id = this.tabId;
    this.tabId = null;
    try { await this.call("DELETE", CAMOFOX_ENDPOINTS.closeTab(id), { userId: this.config.userId }); } catch { /* server may have reaped it */ }
  }
}
