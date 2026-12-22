declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    INGEST_TOKEN?: string;
    /** Present only when the deploy was built with CLOUDFLARE_AI=1. */
    AI?: import("./lib/meaning-search").MeaningModel;
    MEANING_SEARCH?: string;
  }
}

declare const __DEPLOYED_SHA__: string;
