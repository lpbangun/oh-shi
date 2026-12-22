/** Two looks until one is chosen. "board": white with one yellow. "pop": black with blue and red. The cookie "look" selects one. */
export type Look = "board" | "pop";
export const readLook = (value: string | undefined): Look => (value === "pop" ? "pop" : "board");
