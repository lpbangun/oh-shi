declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    INGEST_TOKEN?: string;
    /** Present only when the deploy was built with CLOUDFLARE_AI=1. */
    AI?: import("./lib/meaning-search").MeaningModel;
    MEANING_SEARCH?: string;
    /** Only on the deployed Worker (vite.config.ts). */
    VISITOR_LIMIT?: import("./lib/request-limits").Limiter;
    AGENT_LIMIT?: import("./lib/request-limits").Limiter;
    ALL_LIMIT?: import("./lib/request-limits").Limiter;
    /** Cloudflare Email Sending, and the Worker secret with the address (lib/silence-mail.ts). */
    ALARM_MAIL?: import("./lib/silence-mail").MailBinding;
    ALARM_MAIL_TO?: string;
  }
}

declare const __DEPLOYED_SHA__: string;
