"use client";

import type { ComponentProps } from "react";

/** Applies the form as soon as the reader picks a choice. Without JavaScript, the Search button does it. */
export function AutoSubmitSelect(props: ComponentProps<"select">) {
  return <select {...props} onChange={(event) => event.currentTarget.form?.requestSubmit()} />;
}
