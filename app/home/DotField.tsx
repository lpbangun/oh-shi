"use client";

import { useEffect, useRef } from "react";

const COLOURS = ["#2f6fed", "#e5b93c", "#1ea65e", "#e1662b"];

/** One dot for each open role. The coloured dots are the roles posted in the last 7 days, by role family. */
export function DotField({ open, fresh, onBlue }: { open: number; fresh: number[]; onBlue?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, host = canvas?.parentElement, ctx = canvas?.getContext("2d");
    if (!canvas || !host || !ctx || !open) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const colour = new Map<number, string>();
    // The same seed on each visit, so the dots do not jump when the page loads again.
    let seed = 7;
    const pick = () => { seed = (seed * 48271) % 2147483647; return seed % open; };
    fresh.forEach((count, group) => { for (let i = 0; i < count && colour.size < open; i++) { let at = pick(); while (colour.has(at)) at = (at + 1) % open; colour.set(at, COLOURS[group]); } });
    let pointer: { x: number; y: number } | null = null, frame = 0;
    const draw = () => {
      frame = 0;
      const { width: w, height: h } = host.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cols = Math.max(1, Math.round(Math.sqrt((open * w) / h))), rows = Math.ceil(open / cols), gx = w / cols, gy = h / rows, base = Math.min(gx, gy) * (onBlue ? 0.17 : 0.115);
      for (let i = 0; i < open; i++) {
        const x = (i % cols + 0.5) * gx, y = (Math.floor(i / cols) + 0.5) * gy, c = colour.get(i);
        const near = pointer ? Math.max(0, 1 - Math.hypot(pointer.x - x, pointer.y - y) / 130) : 0;
        ctx.fillStyle = onBlue ? (c ? "#fff" : "rgba(255,255,255,.42)") : c || (near ? "#a9a698" : "#c9c7b8");
        const size = (c ? base * 1.7 : base) * (1 + near * 1.5);
        if (onBlue) ctx.fillRect(x - size, y - size, size * 2, size * 2);
        else { ctx.beginPath(); ctx.arc(x, y, size, 0, 7); ctx.fill(); }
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
  }, [open, fresh, onBlue]);
  return <canvas ref={ref} className="hero-dots" aria-hidden="true" />;
}
