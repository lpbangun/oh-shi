import { postingPlainText } from "./pay-range";

/** The first words of a posting, cut at a word. They usually say what the company does. */
export function postingStart(text: string | null | undefined, length = 200) {
  // Bodies can hold 20 KB; the start is enough, also when a cut tag remains.
  const plain = postingPlainText((text || "").slice(0, 3000).replace(/(?:<|&lt;)(?:(?!>|&gt;)[\s\S])*$/, "")).slice(0, length + 1);
  if (!plain || /^Canonical posting for /.test(plain)) return null;
  return plain.length > length ? `${plain.slice(0, length).replace(/\s+\S*$/, "")}…` : plain;
}
