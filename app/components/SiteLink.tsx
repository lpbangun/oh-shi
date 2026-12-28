"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, type ComponentProps } from "react";

/** The pointer must rest this long on a link, so that a move across a list asks for nothing. */
const REST_MS = 80;

/**
 * The link of the whole site. next/link asks the server for the page of every link on the
 * screen: one view of the home page made nine more pages. This one asks for a page only
 * when the pointer rests on its link, so the click is still fast.
 */
export default function SiteLink({ onMouseEnter, onMouseLeave, ...props }: Omit<ComponentProps<typeof Link>, "prefetch" | "href"> & { href: string }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const page = props.href.startsWith("/") && !/^\/(?:api|exports|site-shots|logo)\/|\.txt$|#/.test(props.href);
  return (
    <Link {...props} prefetch={false}
      onMouseEnter={(event) => { onMouseEnter?.(event); clearTimeout(timer.current); if (page) timer.current = setTimeout(() => router.prefetch(props.href), REST_MS); }}
      onMouseLeave={(event) => { onMouseLeave?.(event); clearTimeout(timer.current); }} />
  );
}
