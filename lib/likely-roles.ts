/** The three most likely types of role beside a raise. It reuses the tested forecast; it is not a second model. */
import { afterRaise } from "./radar/after-raise";
import type { NextRolesForecast } from "./radar/next-roles";

export type LikelyRoles =
  | { kind: "forecast"; until: string; roles: Array<{ role: string; percent: string; listedNow: boolean }> }
  /** Not about this company: what others posted after such a round. So it never has a percentage. */
  | { kind: "common"; roundType: string; estimated: boolean; roles: string[] };

export function likelyRoles(
  forecast: NextRolesForecast | null, raise: { roundType: string; roundInferred: boolean; announcedOn: string }, now: Date,
): LikelyRoles | null {
  if (forecast?.status === "forecast" && forecast.period && forecast.period.to >= now.toISOString().slice(0, 10)) {
    // Under about 10% a type is not "likely".
    const roles = forecast.roles.slice(0, 3).filter((item) => item.probability >= 0.075)
      .map((item) => ({ role: item.role, percent: item.percent, listedNow: item.listed_now }));
    return roles.length ? { kind: "forecast", until: forecast.period.to, roles } : null;
  }
  const common = afterRaise({ ...raise, roundInferred: false }, now);
  return common ? { kind: "common", roundType: raise.roundType, estimated: raise.roundInferred, roles: common.posted.slice(0, 3).map(([role]) => role) } : null;
}
