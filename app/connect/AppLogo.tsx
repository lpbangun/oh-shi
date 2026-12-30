/** Apps with a logo file in public/app-logos. Take an id out, and its button shows the name in text only. VS Code is not here: its brand page needs a yes from Microsoft for a button. */
const LOGOS = new Set(["claude", "chatgpt", "gemini", "claude-code", "codex", "cursor", "opencode", "pi", "openclaw", "hermes"]);
export const hasLogo = (id: string) => LOGOS.has(id);

/** The app's own logo, only to name the app that a button opens. The words beside it, or the label of the button, say the name. */
export function AppLogo({ id, size = 20 }: { id: string; size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return hasLogo(id) ? <img src={`/app-logos/${id}.svg`} width={size} height={size} alt="" /> : null;
}
