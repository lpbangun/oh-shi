/**
 * Guards for the three mistakes a user notices first:
 *  1. a wrong raise on the board  -> verifyRaises: a strict second LLM check
 *  2. a weak X hiring lead        -> lead quality on the X classifier (x-signals)
 *  3. a bad new company from a raise -> newCompanyFlags: fund names, near
 *     duplicates of companies we already track, same-run repeats
 */
import { completeJson, type LlmDeps } from "./llm";
import { normalizeCompanyName, type RaiseRecord } from "./raises";
import { likelyStartupName } from "./form-d";

export type RaiseCandidate = { raise: RaiseRecord; evidence: string; firstSale?: string | null };
export type RaiseVerdict = { ok: boolean; problem: string | null };

/**
 * Second look at every raise before it is stored. Without an LLM, raises pass
 * (the first-pass filters still apply) and are marked unchecked.
 */
export async function verifyRaises(candidates: RaiseCandidate[], deps: LlmDeps) {
  const verdicts = new Map<RaiseCandidate, RaiseVerdict & { checked: boolean }>();
  for (let index = 0; index < candidates.length; index += 12) {
    const batch = candidates.slice(index, index + 12);
    const result = await completeJson<Map<string, RaiseVerdict>>({
      task: "raise_verify_v1",
      system: "You are the last check before a startup funding round is shown to job seekers. For each item decide ok=true only if ALL hold: it is a new equity round (pre-seed to growth) actually raised by this company, not a VC or investment fund, SPV, real-estate, mining, bank, public company, debt, grant, acquisition, a joke, a hypothetical, a round from years ago, or a roundup of other companies' deals; the company name is the raising company's real bare name (not a descriptor or the author's name); the amount, if given, matches the evidence. Otherwise ok=false and problem = a few words naming what is wrong.",
      user: JSON.stringify({
        schema: '{"items":[{"id":"","ok":true,"problem":null}]}',
        items: batch.map((candidate, offset) => ({
          id: String(offset), company: candidate.raise.companyName, round: candidate.raise.roundType,
          amount_usd: candidate.raise.amountUsd, source: candidate.raise.sourceKind, evidence: candidate.evidence.slice(0, 700),
        })),
      }),
      maxTokens: 800,
      validate: (value) => {
        const items = (value as { items?: unknown })?.items;
        if (!Array.isArray(items)) return null;
        const out = new Map<string, RaiseVerdict>();
        for (const item of items as Array<Record<string, unknown>>) {
          if (typeof item.ok !== "boolean") continue;
          out.set(String(item.id), { ok: item.ok, problem: typeof item.problem === "string" && item.problem.trim() ? item.problem.trim().slice(0, 120) : null });
        }
        return out.size ? out : null;
      },
    }, deps);
    batch.forEach((candidate, offset) => {
      const verdict = result.value?.get(String(offset));
      // A raise the checker skipped or could not judge is held back, not shown.
      verdicts.set(candidate, verdict ? { ...verdict, checked: true }
        : deps.config ? { ok: false, problem: "second check gave no answer", checked: false }
        : { ok: true, problem: null, checked: false });
    });
  }
  return verdicts;
}

function editDistance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

export type NewCompanyFlag = { name: string; sources: string[]; flags: string[] };

/**
 * Raises with no known company become new-company candidates. Flag the ones
 * likely to be wrong: fund or vehicle names, near-duplicates of companies we
 * already track (a second "Runlayer"), and one company under several names.
 */
export function newCompanyFlags(raises: RaiseRecord[], known: Array<{ name: string; domain: string }>): NewCompanyFlag[] {
  const knownKeys = known.map((company) => ({ key: normalizeCompanyName(company.name), company }));
  const exact = new Set(knownKeys.map((item) => item.key));
  const byKey = new Map<string, NewCompanyFlag>();
  for (const raise of raises) {
    if (raise.companyDomain) continue;
    const key = normalizeCompanyName(raise.companyName);
    if (!key || exact.has(key)) continue;
    const entry = byKey.get(key) || { name: raise.companyName, sources: [], flags: [] };
    if (!entry.sources.includes(raise.sourceKind)) entry.sources.push(raise.sourceKind);
    byKey.set(key, entry);
  }
  for (const [key, entry] of byKey) {
    if (!likelyStartupName(entry.name) || /\b(ventures?|capital|fund|partners|investments?|spv)\b/i.test(entry.name)) entry.flags.push("looks like a fund or vehicle");
    if (key.length < 4) entry.flags.push("name too short to match safely");
    const near = knownKeys.find((item) => item.key.length >= 5 && key.length >= 5 && (item.key.includes(key) || key.includes(item.key) || editDistance(item.key, key) <= 2));
    if (near) entry.flags.push(`near-duplicate of ${near.company.name} (${near.company.domain})`);
    const sibling = [...byKey.keys()].find((other) => other !== key && other.length >= 5 && key.length >= 5 && (other.includes(key) || key.includes(other) || editDistance(other, key) <= 2));
    if (sibling) entry.flags.push(`same run also has "${byKey.get(sibling)!.name}"`);
  }
  return [...byKey.values()];
}
