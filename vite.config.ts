import vinext from "vinext";
import { execFileSync } from "node:child_process";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { fontPreloads } from "./build/font-preloads";
import { sites } from "./build/sites-vite-plugin";
import { LIMITS } from "./lib/request-limits";
import { ALARM_MAIL_FROM } from "./lib/silence-mail";
import { WORKER_CRONS } from "./lib/worker-clock";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;
// Standalone Cloudflare deploy (ohshi.work and workers.dev): set these at build time to bind
// the real D1 database. Without them the Sites placeholder is kept.
const d1DatabaseId =
  process.env.CLOUDFLARE_D1_DATABASE_ID || SITE_CREATOR_PLACEHOLDER_DATABASE_ID;
const d1DatabaseName = process.env.CLOUDFLARE_D1_DATABASE_NAME || "site-creator-d1";
const workerName = process.env.CLOUDFLARE_WORKER_NAME;
const deployedSha = process.env.DEPLOYED_SHA || (() => {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error("A Git SHA is required to build a deployable refresh contract.");
  }
})();
if (!/^[0-9a-f]{40}$/i.test(deployedSha)) {
  throw new Error("DEPLOYED_SHA must be a full 40-character Git commit SHA.");
}

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const localVars: Record<string, string> = {};
if (process.env.INGEST_TOKEN) localVars.INGEST_TOKEN = process.env.INGEST_TOKEN;

const localBindingConfig = {
  ...(workerName ? { name: workerName } : {}),
  // ohshi.work is added to the Worker in the Cloudflare dashboard; a deploy does not change it.
  // workers.dev must stay on: the scheduled jobs, the live checks and older agent links use it.
  workers_dev: true,
  main: "./worker/index.ts",
  compatibility_flags: ["nodejs_compat"],
  vars: localVars,
  // The timer runs only on the standalone Worker.
  ...(workerName ? { triggers: { crons: WORKER_CRONS } } : {}),
  // Stored answers (lib/edge-cache.ts) and limits (lib/request-limits.ts), also only there.
  ...(workerName ? {
    // Not in front of the default part: that part counts each visitor (worker/index.ts).
    exports: { default: { type: "worker" as const, cache: { enabled: false } }, Site: { type: "worker" as const, cache: { enabled: true } } },
    ratelimits: Object.entries(LIMITS).map(([name, simple], index) => ({ name, namespace_id: String(5201 + index), simple })),
    // The email when GitHub is silent (lib/silence-mail.ts). It sends only when the secret ALARM_MAIL_TO is set.
    send_email: [{ name: "ALARM_MAIL", allowed_sender_addresses: [ALARM_MAIL_FROM] }],
  } : {}),
  // Search by meaning. Without it, the search uses words only.
  ...(process.env.CLOUDFLARE_AI === "1" ? { ai: { binding: "AI" } } : {}),
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: d1DatabaseName,
          database_id: d1DatabaseId,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    define: {
      __DEPLOYED_SHA__: JSON.stringify(deployedSha),
    },
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    plugins: [
      vinext(),
      sites(),
      fontPreloads(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
    ],
  };
});
