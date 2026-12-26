/**
 * The colours of the logo panel, which a company without a site picture gets.
 * Reads the pixels (red, green, blue, alpha) of a small copy of the logo.
 */
export type LogoColours = { panel: string | null; darkTile: boolean };

export function logoColours(pixels: ArrayLike<number>): LogoColours {
  const groups = new Map<number, { count: number; red: number; green: number; blue: number }>();
  let solid = 0, clear = 0, white = 0, strong = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2];
    if (pixels[i + 3] < 128) { clear += 1; continue; }
    solid += 1;
    const high = Math.max(red, green, blue), low = Math.min(red, green, blue);
    if (low > 225) white += 1;
    // Grey, black and white say little about a company: only clear colours count.
    if (high < 60 || (high - low) / high < 0.35) continue;
    strong += 1;
    const key = (red >> 5) * 64 + (green >> 5) * 8 + (blue >> 5);
    const group = groups.get(key) ?? { count: 0, red: 0, green: 0, blue: 0 };
    group.count += 1; group.red += red; group.green += green; group.blue += blue;
    groups.set(key, group);
  }
  // A white logo without a background needs a dark tile, or nobody sees it.
  const darkTile = clear > 0 && solid > 0 && white / solid > 0.8;
  const best = [...groups.values()].sort((a, b) => b.count - a.count)[0];
  if (!best || strong / solid < 0.05) return { panel: null, darkTile };
  return { panel: `rgb(${[best.red, best.green, best.blue].map((sum) => Math.round(sum / best.count)).join(" ")})`, darkTile };
}
