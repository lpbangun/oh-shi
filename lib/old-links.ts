import { env } from "cloudflare:workers";
import { ensureDatabase } from "./data";
import { findOldJob } from "./old-link-store";

export async function getOldJob(id: string) {
  await ensureDatabase();
  return findOldJob(env.DB, id);
}
