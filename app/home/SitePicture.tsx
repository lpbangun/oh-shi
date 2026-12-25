"use client";

import { useEffect, useRef, useState } from "react";

/** The company's name on a colour, and the picture of its site on top. When the picture is missing or does not load, the name stays. */
export function SitePicture({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);
  // An error before the page is ready never reaches onError: check once it is.
  useEffect(() => {
    if (image.current?.complete && image.current.naturalWidth === 0) setFailed(src);
  }, [src]);
  return (
    <>
      <span className="site-name" aria-hidden="true">{name}</span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src && failed !== src ? <img ref={image} src={src} alt="" width={1600} height={1000} decoding="async" onError={() => setFailed(src)} /> : null}
    </>
  );
}
