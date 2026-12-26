"use client";

import { useEffect, useRef, useState } from "react";
import type { DeckItem } from "./SignalsDeck";

type Widgets = { createTweet: (id: string, box: HTMLElement, options: object) => Promise<HTMLElement | undefined> };
type WithX = Window & { twttr?: { widgets?: Widgets; ready?: (then: (twttr: { widgets: Widgets }) => void) => void } };

/** X's own script. It loads only after a visitor asks for a post. */
function xWidgets(): Promise<Widgets> {
  const page = window as WithX;
  return new Promise((resolve, reject) => {
    const done = () => (page.twttr?.ready ? page.twttr.ready((twttr) => resolve(twttr.widgets)) : reject(new Error("no widgets")));
    if (page.twttr?.widgets) return done();
    const script = document.createElement("script");
    script.src = "https://platform.twitter.com/widgets.js";
    script.async = true;
    script.onload = done;
    script.onerror = () => { script.remove(); reject(new Error("blocked")); };
    document.head.appendChild(script);
  });
}

/** LinkedIn's own frame for a public post. */
export function linkedInEmbed(url: string) {
  const found = /(activity|share|ugcPost)[-:](\d{10,25})/.exec(url);
  return found ? `https://www.linkedin.com/embed/feed/update/urn:li:${found[1]}:${found[2]}` : null;
}

function XPost({ url }: { url: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "shown" | "none">("loading");
  useEffect(() => {
    let live = true;
    const id = /\/status\/(\d+)/.exec(url)?.[1];
    const slow = window.setTimeout(() => { if (live) setState((now) => (now === "loading" ? "none" : now)); }, 10_000);
    const target = document.createElement("div");
    box.current?.appendChild(target);
    (id ? xWidgets().then((widgets) => (live ? widgets.createTweet(id, target, { dnt: true, conversation: "none", align: "center" }) : undefined)) : Promise.resolve(undefined))
      .then((post) => { if (live) setState(post ? "shown" : "none"); }, () => { if (live) setState("none"); });
    return () => { live = false; window.clearTimeout(slow); target.remove(); };
  }, [url]);
  return (
    <>
      <div ref={box} />
      {state === "shown" ? null : <p role="status">{state === "loading" ? "The post loads from X." : "The post did not load. The author can have deleted it."}</p>}
    </>
  );
}

/** The post in the official view of its site. We keep no copy of the words, so a deleted post is gone here too. */
export function PostView({ item, onClose }: { item: DeckItem | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (item && !dialog.current?.open) dialog.current?.showModal(); }, [item]);
  const frame = item?.network === "LinkedIn" ? linkedInEmbed(item.post) : null;
  return (
    <dialog className="sg-list sg-view" ref={dialog} aria-label={item ? `The post by ${item.person}` : "The post"} onClose={onClose}
      onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
      {item ? (
        <div>
          <header><h3>{item.person}</h3><button type="button" className="a-btn" onClick={() => dialog.current?.close()}>Close</button></header>
          <div className="sg-embed">
            {frame ? <iframe key={frame} src={frame} title={`LinkedIn post by ${item.person}`} referrerPolicy="strict-origin-when-cross-origin" />
              : item.network === "X" ? <XPost key={item.post} url={item.post} /> : null}
          </div>
          <p className="sg-remove"><a href={item.post} target="_blank" rel="noreferrer">Open the post on {item.network}</a></p>
        </div>
      ) : null}
    </dialog>
  );
}
