/**
 * App directories check that we own the domain: they give a text and look for
 * it at a fixed address. These texts are public, not secret. Paste the text
 * from the directory's own page. An empty text gives the normal "not found".
 * The Worker answers here, because the page router skips folders with a dot.
 */
export const DIRECTORY_PROOF: Record<string, { text: string; type: string }> = {
  "/.well-known/openai-apps-challenge": { text: "", type: "text/plain; charset=utf-8" },
  // The content of the file google-connected-apps.json.
  "/.well-known/google-connected-apps": { text: "", type: "application/json" },
};

export function proofResponse(path: string, proofs = DIRECTORY_PROOF): Response | null {
  const proof = Object.hasOwn(proofs, path) ? proofs[path] : null;
  return proof?.text ? new Response(proof.text, { headers: { "Content-Type": proof.type, "Cache-Control": "no-store" } }) : null;
}
