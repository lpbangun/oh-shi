"use client";

import { markLetters, markPattern } from "@/lib/home/company-mark";
import { logoColours, type LogoColours } from "@/lib/home/logo-colour";
import { logoUrl } from "@/lib/site-icon";
import { useCallback, useEffect, useRef, useState } from "react";
import "./site-picture.css";

type Ready = LogoColours & { width: number };

function readLogo(image: HTMLImageElement): Ready {
  // An SVG without a size has a natural width of 0 in some browsers.
  const width = image.naturalWidth || 128;
  try {
    const canvas = Object.assign(document.createElement("canvas"), { width: 32, height: 32 });
    const draw = canvas.getContext("2d", { willReadFrequently: true })!;
    draw.drawImage(image, 0, 0, 32, 32);
    return { ...logoColours(draw.getImageData(0, 0, 32, 32).data), width };
  } catch {
    return { panel: null, darkTile: false, width };
  }
}

/** The company's real logo, large, on the main colour of that logo. It stays hidden until the logo has loaded. */
function LogoPanel({ domain, onFail }: { domain: string; onFail: (domain: string) => void }) {
  const [ready, setReady] = useState<Ready | null>(null);
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => {
    setFailed(true);
    onFail(domain);
  }, [domain, onFail]);
  // A logo that loads before the page is ready never reaches onLoad: check once it is there.
  const image = useCallback((element: HTMLImageElement | null) => {
    if (!element?.complete) return;
    if (element.naturalWidth) setReady(readLogo(element)); else fail();
  }, [fail]);
  if (failed) return null;
  return (
    <span className="site-logo" data-ready={ready ? "" : undefined} style={ready?.panel ? { background: ready.panel } : undefined} aria-hidden="true">
      <span data-dark={ready?.darkTile ? "" : undefined}>
        {/* A small logo is shown at twice its size at most, so it stays sharp. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img ref={image} src={logoUrl(domain)} alt="" width={128} height={128} decoding="async" style={ready ? { maxWidth: ready.width * 2 } : undefined}
          onLoad={(event) => setReady(readLogo(event.currentTarget))} onError={fail} />
      </span>
    </span>
  );
}

/** A picture is stored 1,280 and 720 pixels wide. Without the small one, its address gives the large one. */
export const shotSources = (shot: string) => ({ srcSet: `${shot}?small=1 720w, ${shot} 1280w`, src: shot });

/**
 * The picture of the company's site. Without one: its logo on its colour. Without a logo: its mark on a colour.
 * "sizes" says how wide the place is, so the browser takes the small picture where that is sharp enough.
 * Low priority, because the words of the page must come first.
 */
export function SitePicture({ src, name, domain, sizes, lazy }: { src: string | null; name: string; domain: string | null; sizes: string; lazy?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [logoFailed, setLogoFailed] = useState<string | null>(null);
  const image = useRef<HTMLImageElement>(null);
  // An error before the page is ready never reaches onError: check once it is.
  useEffect(() => {
    if (image.current?.complete && image.current.naturalWidth === 0) setFailed(src);
  }, [src]);
  const shown = src && failed !== src ? src : null;
  const letters = markLetters(name);
  const pattern = markPattern(name);
  const showLetters = !domain || logoFailed === domain;
  return (
    <>
      <span className="site-mark" aria-hidden="true">
        <svg viewBox="0 0 8 5" preserveAspectRatio="xMidYMid slice" aria-hidden="true" shapeRendering="crispEdges">
          {pattern.flatMap((row, y) => row.map((cell, x) => cell ? <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000" fillOpacity={cell === 2 ? 0.11 : 0.05} /> : null))}
        </svg>
        <span data-count={showLetters ? [...letters].length : undefined}>
          <i>{showLetters ? <b>{letters}</b> : null}</i>
        </span>
      </span>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {shown ? <img ref={image} {...shotSources(shown)} sizes={sizes} loading={lazy ? "lazy" : undefined} alt="" width={1600} height={1000} decoding="async" fetchPriority="low" onError={() => setFailed(shown)} />
        : domain ? <LogoPanel key={domain} domain={domain} onFail={setLogoFailed} /> : null}
    </>
  );
}
