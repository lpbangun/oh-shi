/**
 * Three looks until one is chosen; the cookie "look" selects one.
 * "paint": white pages, two paintings. "glass": light 3D shapes behind clear panels. "pop": colour blocks.
 */
export type Look = "paint" | "glass" | "pop";
export const readLook = (value: string | undefined): Look => (value === "pop" || value === "glass" ? value : "paint");
