import { readTimer, writeMeta, readMeta } from "./pipeline-status";

/**
 * The alarm (scripts/health/pipeline-watch.mjs) and the clock of the daily jobs both run on
 * GitHub Actions. If GitHub stops, neither can tell anyone. The Worker's own timer runs
 * somewhere else, so it looks at the last refresh that came from GitHub and sends an email.
 *
 * The address is the Worker secret ALARM_MAIL_TO. This repository is public: never write it here.
 */
export const ALARM_MAIL_FROM = "alarm@alerts.ohshi.work";
/** GitHub's refresh comes every 4 hours. The same limit as the alarm uses. */
export const GITHUB_SILENT_HOURS = 9;
export const MAIL_AGAIN_HOURS = 24;
const SENT_KEY = "mail:github-silent";
const TESTED_KEY = "mail:first-test";

export type MailBinding = { send(message: { from: string; to: string; subject: string; text: string }): Promise<unknown> };
type Settings = { DB: D1Database; ALARM_MAIL?: MailBinding; ALARM_MAIL_TO?: string };

const hoursSince = (iso: string, now: string) => (Date.parse(now) - Date.parse(iso)) / 3_600_000;

/** Called by the Worker's timer. Returns what it did, for the log and the tests. */
export async function mailWhenGitHubIsSilent(env: Settings, now: string) {
  if (!env.ALARM_MAIL || !env.ALARM_MAIL_TO) return "off";
  // One email after the set-up proves the way to the inbox before it is needed.
  if (!await readMeta(env.DB, TESTED_KEY)) {
    await env.ALARM_MAIL.send({
      from: ALARM_MAIL_FROM,
      to: env.ALARM_MAIL_TO,
      subject: "OH SHI: the alarm email works",
      text: `This is the one test email after the set-up. You get the next email only when GitHub has started no job refresh for ${GITHUB_SILENT_HOURS} hours.`,
    });
    await writeMeta(env.DB, TESTED_KEY, now);
    return "tested";
  }
  const last = await readTimer(env.DB, "github");
  if (!last || hoursSince(last, now) <= GITHUB_SILENT_HOURS) return "fine";
  const sent = await readMeta(env.DB, SENT_KEY);
  if (sent && hoursSince(sent, now) < MAIL_AGAIN_HOURS) return "already sent";
  await env.ALARM_MAIL.send({
    from: ALARM_MAIL_FROM,
    to: env.ALARM_MAIL_TO,
    subject: "OH SHI: GitHub does not start our jobs",
    text: [
      `The last job refresh from GitHub was at ${last} (UTC). That is more than ${GITHUB_SILENT_HOURS} hours ago.`,
      "",
      "The site still works, and Cloudflare still checks the job boards. The daily jobs (raises, hiring posts, new companies) and the normal alarm do not run.",
      "",
      "What to look at:",
      "1. GitHub itself: https://www.githubstatus.com",
      "2. The runs: https://github.com/lpbangun/oh-shi/actions",
      "3. GitHub stops schedules when it disables a workflow. The page of the workflow then shows a button to enable it.",
      "",
      "You get this email once a day until a refresh from GitHub comes in.",
    ].join("\n"),
  });
  // After the send: a mail that failed is tried again at the next tick.
  await writeMeta(env.DB, SENT_KEY, now);
  return "sent";
}
