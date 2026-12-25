"use client";

import { useEffect, useRef } from "react";

/** One dot for each open role. The white ones were posted in the last 7 days. */
export function DotField({ open, fresh }: { open: number; fresh: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, host = canvas?.parentElement, ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx || !open) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const white = new Set<number>();
    // The same seed on each visit, so the dots do not jump when the page loads again.
    let seed = 7;
    const pick = () => { seed = (seed * 48271) % 2147483647; return seed % open; };
    while (white.size < Math.min(fresh, open)) { let at = pick(); while (white.has(at)) at = (at + 1) % open; white.add(at); }
    let pointer: { x: number; y: number } | null = null, frame = 0;
    const draw = () => {
      frame = 0;
      const { width: w, height: h } = host.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cols = Math.max(1, Math.round(Math.sqrt((open * w) / h))), rows = Math.ceil(open / cols), gx = w / cols, gy = h / rows, base = Math.min(gx, gy) * 0.17;
      for (let i = 0; i < open; i++) {
        const x = (i % cols + 0.5) * gx, y = (Math.floor(i / cols) + 0.5) * gy, isNew = white.has(i);
        const near = pointer ? Math.max(0, 1 - Math.hypot(pointer.x - x, pointer.y - y) / 130) : 0;
        ctx.fillStyle = isNew ? "#fff" : "rgba(255,255,255,.42)";
        const size = (isNew ? base * 1.7 : base) * (1 + near * 1.5);
        ctx.fillRect(x - size, y - size, size * 2, size * 2);
      }
    };
    const ask = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const move = (event: PointerEvent) => { const box = host.getBoundingClientRect(); pointer = { x: event.clientX - box.left, y: event.clientY - box.top }; ask(); };
    const leave = () => { pointer = null; ask(); };
    const watch = new ResizeObserver(ask);
    watch.observe(host);
    if (!still) { host.addEventListener("pointermove", move); host.addEventListener("pointerleave", leave); }
    draw();
    return () => { watch.disconnect(); cancelAnimationFrame(frame); host.removeEventListener("pointermove", move); host.removeEventListener("pointerleave", leave); };
  }, [open, fresh]);
  return <canvas ref={ref} className="hero-dots" aria-hidden="true" />;
}
