/**
 * Strict matching rules for free raise confirmation. The failure to avoid is
 * confirming a raise with a different company's news ("Moss" the dev tool vs
 * "Moss" the fleet company), so a name has to appear as a whole phrase and a
 * short or common name needs a second signal.
 */
import { amountUsdFromText, roundTypeFromText, type RoundType } from "../raises";

const LEGAL = new Set(["inc", "incorporated", "llc", "corp", "corporation", "co", "ltd", "limited", "plc", "pbc", "lp", "llp"]);

/** Lowercase words of a company name, legal suffixes dropped ("Acme Labs, Inc." -> acme labs). */
export function nameWords(name: string) {
  const words = name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  while (words.length > 1 && LEGAL.has(words[words.length - 1])) words.pop();
  return words;
}

/** The name appears in the text as a whole phrase (word boundaries, same word order). */
export function textNamesCompany(text: string, companyName: string) {
  const target = nameWords(companyName);
  if (!target.length || (target.length === 1 && target[0].length < 2)) return false;
  const words = text.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().split(" ");
  for (let index = 0; index + target.length <= words.length; index += 1) {
    if (target.every((word, offset) => words[index + offset] === word)) return true;
  }
  return false;
}

/** Whole-name equality for structured names (SEC entity names). */
export function sameCompanyName(a: string, b: string) {
  const left = nameWords(a).join(" ");
  return Boolean(left) && left === nameWords(b).join(" ");
}

const COMMON = new Set([
  "moss", "mercury", "ramp", "scale", "notion", "linear", "stripe", "plaid", "brex", "deel", "gusto", "rippling", "retool", "loom", "front", "slate", "arc",
  "orbit", "echo", "nova", "apex", "atlas", "summit", "pilot", "spark", "bolt", "flow", "ledger", "relay", "signal", "harvest", "canvas", "forge", "lattice",
  "vector", "matter", "common", "future", "base", "clear", "gather", "mosaic", "beacon", "anchor", "bridge", "compass", "origin", "prime", "spring", "stack",
]);

/** One short or dictionary-like word: a name match alone is not enough. */
export function isShortOrCommonName(companyName: string) {
  const words = nameWords(companyName);
  return words.length === 1 && (words[0].length <= 5 || COMMON.has(words[0]));
}

export const amountClose = (a: number | null | undefined, b: number | null | undefined) => Boolean(a && b && Math.abs(a - b) / Math.max(a, b) <= 0.25);

export type FundingMention = { round: RoundType; amountUsd: number | null };

const FUNDING_WORD = /\b(rais(?:e|es|ed|ing)|funding|fundrais\w*|series\s*[a-k]|pre[-\s]?seed|seed round|seed funding|closes|secures|financing|investment|led by)\b/i;

export const mentionsFunding = (text: string) => FUNDING_WORD.test(text);

export function fundingMention(text: string): FundingMention {
  return { round: roundTypeFromText(text), amountUsd: amountUsdFromText(text) };
}

export type Comparison = "match" | "mismatch" | "unknown";

/**
 * A mention agrees with the raise when the round is the same (both known, ours
 * not merely inferred) or the amount is within 25%. It disagrees only when it
 * states something we can compare and nothing agrees.
 */
export function compareMention(raise: { roundType: RoundType; roundInferred: boolean; amountUsd: number | null }, mention: FundingMention): Comparison {
  const ourRound = raise.roundType !== "unknown" && !raise.roundInferred;
  const roundKnown = ourRound && mention.round !== "unknown";
  const amountKnown = Boolean(raise.amountUsd && mention.amountUsd);
  if (roundKnown && mention.round === raise.roundType) return "match";
  if (amountKnown && amountClose(raise.amountUsd, mention.amountUsd)) return "match";
  if (roundKnown || amountKnown) return "mismatch";
  return "unknown";
}

export const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
