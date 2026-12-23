/**
 * "pop" is the look that was chosen. The other two stay behind the cookie "look" until the new site is live.
 * "paint": white pages, two paintings. "glass": light 3D shapes behind clear panels. "pop": colour blocks.
 */
export type Look = "paint" | "glass" | "pop";
export const readLook = (value: string | undefined): Look => (value === "paint" || value === "glass" ? value : "pop");
