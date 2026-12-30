/** Cloudflare Worker entry point for OH SHI. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { withEnv, WorkerEntrypoint } from "cloudflare:workers";
import { bookRows, countRows, isUsedUp, pauseResponse, rowLimit } from "../lib/daily-stop";
import { cleanAddress, isStoredPage, removesPerson, withStoreRules } from "../lib/edge-cache";
import { proofResponse } from "../lib/directory-proof";
import { oldSearchTarget } from "../lib/old-search";
import { BUSY_TEXT, bookVisitorRows, mayVisit, withRows, withShortBody, type LimitBindings } from "../lib/request-limits";
import { refuseMethod } from "../lib/request-methods";
import { withSafeHeaders } from "../lib/safe-headers";
import { watchDatabase } from "../lib/watched-db";
import { runWorkerCron } from "../lib/worker-clock";

interface Env extends LimitBindings {
  ASSETS: Fetcher;
  DB: D1Database;
  INGEST_TOKEN?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  /** The store in front of the Worker. Missing on a local server. */
  cache?: { purge(options: { purgeEverything: true }): Promise<{ success: boolean }> };
  /** The other parts of this Worker. Cloudflare looks in the store before it starts `Site`. */
  exports?: { Site?: { fetch(request: Request): Promise<Response> } };
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

/** The scheduled jobs send the token; no limit and no daily stop holds them. */
const isOwn = (request: Request, env: Env) => Boolean(env.INGEST_TOKEN) && request.headers.get("authorization") === `Bearer ${env.INGEST_TOKEN}`;

/**
 * The front door: it sees each request before the store does (`exports` in
 * vite.config.ts). It counts the visitor and removes words that change nothing.
 * Limits belong here, because the store answers many requests itself.
 */
const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const refused = refuseMethod(request);
    if (refused) return refused;
    const url = new URL(request.url);
    const clean = request.method === "GET" || request.method === "HEAD" ? cleanAddress(url) : url;
    if (!isOwn(request, env) && !await mayVisit(env, clean, request.headers.get("cf-connecting-ip"))) {
      return new Response(BUSY_TEXT, { status: 429, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8", "Retry-After": "10" } });
    }
    let asked: Request | null = clean.href === url.href ? request : new Request(clean, request);
    if (!isOwn(request, env)) asked = await withShortBody(asked);
    if (!asked) return new Response("This request is too long.", { status: 413, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
    const made = await (ctx.exports?.Site ? ctx.exports.Site.fetch(asked) : answer(asked, env, ctx));
    const response = new Response(made.body, made);
    bookVisitorRows(response.headers, request.headers.get("cf-connecting-ip"));
    return response;
  },

  async scheduled(event: { cron: string; scheduledTime: number }, env: Env, ctx: ExecutionContext) {
    await runWorkerCron(event, env.INGEST_TOKEN, (request) => handler.fetch(request, env, ctx));
  },
};

export default {
  ...worker,
  fetch: async (request: Request, env: Env, ctx: ExecutionContext) => withSafeHeaders(await worker.fetch(request, env, ctx)),
};

/** The site behind the store. It empties the store itself, because a purge reaches only the part that calls it. */
export class Site extends WorkerEntrypoint<Env> {
  fetch(request: Request) {
    return answer(request, this.env, this.ctx as unknown as ExecutionContext);
  }
}

async function answer(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const oldSearch = request.method === "GET" ? oldSearchTarget(url) : null;
  if (oldSearch) {
    // A path without a host: the stored answer serves both addresses of the site.
    return withStoreRules(request.method, url, new Response(null, { status: 301, headers: { Location: oldSearch } }), false);
  }
  const isPublicAgentRoute =
    url.pathname === "/llms.txt" ||
    url.pathname === "/skill.md" ||
    url.pathname === "/find" ||
    url.pathname === "/agent-policy.json" ||
    url.pathname === "/robots.txt" ||
    url.pathname.startsWith("/api/v1/") ||
    url.pathname.startsWith("/exports/");

  if (request.method === "OPTIONS" && isPublicAgentRoute) {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Cache-Control, If-None-Match",
        "Access-Control-Max-Age": "86400",
      },
    });
  }

  const proof = proofResponse(url.pathname);
  if (proof) return proof;

  if (url.pathname === "/_vinext/image") {
    const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
    return handleImageOptimization(request, {
      fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
      transformImage: async (body, { width, format, quality }) => {
        const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
        return result.response();
      },
    }, allowedWidths);
  }

  const isOwnJob = isOwn(request, env);
  if (!isOwnJob && await isUsedUp(env.DB, rowLimit(url))) return pauseResponse(url);

  let databaseFailed = false;
  let rowsRead = 0;
  const isPublic = !isOwnJob && !url.pathname.startsWith("/api/internal/");
  const watchedEnv = { ...env, DB: watchDatabase(env.DB, () => { databaseFailed = true; }, isPublic ? (rows) => { rowsRead += rows; countRows(rows); } : undefined) };
  let response = await (withEnv(watchedEnv, () => handler.fetch(request, watchedEnv, ctx)) as Promise<Response>);
  if (isPublicAgentRoute) {
    const headers = new Headers(response.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Access-Control-Expose-Headers", "ETag, Content-Disposition");
    response = new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  // A page is made while it is sent. Wait for its end, to know if a part of it failed.
  if (isStoredPage(request.method, url.pathname) && response.ok) response = new Response(await response.arrayBuffer(), response);
  // A person who asked to be deleted must leave the stored pages too.
  if (ctx.cache && removesPerson(request.method, url.pathname, response)) {
    const { cache } = ctx;
    const empty = async () => {
      const purged = await cache.purge({ purgeEverything: true }).catch(() => null);
      if (!purged?.success) console.error("The stored pages were not deleted; they end after 15 minutes.");
    };
    await empty();
    // A page that was being made at that moment can still hold the person, and is stored after it.
    ctx.waitUntil(new Promise((done) => setTimeout(done, 10_000)).then(empty));
  }
  if (isPublic && response.body && url.pathname.startsWith("/exports/")) {
    // An export reads the database while it is sent. Its rows are known at the end.
    const { readable, writable } = new TransformStream();
    ctx.waitUntil(response.body.pipeTo(writable).catch(() => {}).then(() => bookRows(env.DB)));
    response = new Response(readable, response);
  } else if (isPublic) ctx.waitUntil(bookRows(env.DB));
  const answered = withStoreRules(request.method, url, response, databaseFailed);
  withRows(answered.headers, rowsRead);
  return answered;
}
