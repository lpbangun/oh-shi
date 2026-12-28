import type { Plugin } from "vite";

/** The line of vinext that lists every font file of the site for loading first. */
export const COLLECT = "const urls = extractFontUrlsFromCSS(css);";

/**
 * vinext 0.0.50 ignores `preload: false` and loads all 23 font files before anything else on
 * every page, with Cyrillic and Vietnamese. This keeps only the two files that every page
 * shows: headlines and text, Latin letters. The browser still gets another file when a page needs it.
 */
export const firstFonts = (css: string) => css.split("@font-face").slice(1)
  .filter((face) => /Schibsted Grotesk|Public Sans/.test(face) && /unicode-range:\s*U\+0000-00FF/.test(face)).join("");

export function fontPreloads(): Plugin {
  return {
    name: "ohshi:font-preloads",
    apply: "build",
    transform(code, id) {
      if (!/vinext\/dist\/shims\/font-google-base\.js/.test(id)) return null;
      if (!code.includes(COLLECT)) throw new Error("vinext changed how it loads fonts first: check build/font-preloads.ts.");
      return { code: code.replace(COLLECT, `const urls = extractFontUrlsFromCSS((${firstFonts.toString()})(css));`), map: null };
    },
  };
}
