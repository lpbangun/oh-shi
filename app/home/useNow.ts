"use client";

import { useSyncExternalStore } from "react";

const MINUTE = 60_000;
const never = () => () => undefined;

/** The visitor's clock, to the minute. `served` is the time on the server, for the first view of a page that can come from the store. */
export const useNow = (served: number) => useSyncExternalStore(never, () => Math.floor(Date.now() / MINUTE) * MINUTE, () => served);
