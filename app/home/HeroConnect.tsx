"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { AGENT_INSTRUCTION, CONNECT_APPS, ONE_CLICK } from "@/lib/connect-agent";
import { AppMark } from "../connect/AppLogo";
import "./hero-connect.css";

type Agent = { id: string; name: string; say: string; code?: boolean; action: string; href?: string; copy?: string; done?: string };

/** What the bar says for the three apps that open a page: what happens after the tap, in one short line. */
const SAY: Record<string, Pick<Agent, "say" | "done">> = {
  claude: { say: "Opens Claude, ready to add." },
  chatgpt: { say: "Opens ChatGPT, ready to ask." },
  gemini: { say: "Copies the link, opens Gemini.", done: "Copied. Paste it under “Custom apps”." },
};
/** The first four always show. The others show when a person opens the row. The full list is on /connect. */
const FIRST = 4;
const AGENTS: Agent[] = ["claude", "chatgpt", "gemini", "claude-code", "codex", "grok-bot", "muse", "opencode", "pi", "hermes", "other"].map((id) => {
  const app = CONNECT_APPS.find((one) => one.id === id)!, link = ONE_CLICK.find((one) => one.id === id);
  if (id === "other") return { id, name: app.name, say: AGENT_INSTRUCTION, code: true, action: "Copy the line", copy: AGENT_INSTRUCTION, done: "Copied. Paste it to your agent." };
  const { name } = app;
  if (app.command) return { id, name, say: app.command, code: true, action: `Copy for ${name}`, copy: app.command, done: "Copied. Paste it in your terminal." };
  if (app.message) return { id, name, say: `Copies a message to send to ${name}.`, action: `Copy for ${name}`, copy: `${app.message} Then find me startup jobs that fit me.`, done: `Copied. Send it to ${name}.` };
  return { id, name, ...SAY[id], action: link!.copyFirst ? `Open ${name}` : link!.action, href: link!.href, copy: link!.copyFirst };
});

/** One bar under the search. The logos are its menu: point at one or tap it, and the bar changes to the button or the text for that agent. */
export function HeroConnect() {
  const [at, setAt] = useState(0);
  const [picked, setPicked] = useState(false);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<"copied" | "blocked" | null>(null);
  const box = useRef<HTMLElement>(null), text = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), moving = useRef(false);
  const agent = AGENTS[at], wide = open || at >= FIRST;

  useEffect(() => () => clearTimeout(timer.current), []);
  // The browser refused the copy: select the text, so that the person can copy it.
  useEffect(() => { if (result === "blocked" && text.current) getSelection()?.selectAllChildren(text.current); }, [result]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", outside); };
  }, [open]);

  const choose = (index: number) => { setPicked(true); if (index !== at) { setAt(index); setResult(null); } };
  const show = () => { moving.current = true; setTimeout(() => { moving.current = false; }, 250); setOpen(true); };
  // A short wait, so that a mouse on its way to the button does not change the agent. The logos move when the row opens, so the first moment does not count.
  const after = (event: PointerEvent, wait: number, run: () => void) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(timer.current);
    timer.current = setTimeout(run, wait);
  };
  const over = (event: PointerEvent, run: () => void) => { if (!moving.current) after(event, 110, run); };
  const stop = () => clearTimeout(timer.current);
  const copy = () => {
    if (!agent.copy) return;
    const refused = () => setResult(agent.href ? null : "blocked");
    if (navigator.clipboard) navigator.clipboard.writeText(agent.copy).then(() => setResult("copied"), refused); else refused();
  };
  const openByKey = () => { stop(); show(); requestAnimationFrame(() => box.current?.querySelectorAll<HTMLElement>("[data-agent]")[FIRST]?.focus({ preventScroll: true })); };

  return (
    <section ref={box} className={`hc${wide ? " hc-open" : ""}`} aria-label="Use your own agent"
      onPointerLeave={(event) => after(event, 300, () => setOpen(false))}
      onKeyDown={(event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); }}>
      <div className="hc-top">
        <p>
          <span className="hc-wide">{picked && agent.id !== "other" ? `Or ask ${agent.name}` : "Or ask your own agent"}</span>
          <span className="hc-phone">{picked && agent.id !== "other" ? `Let ${agent.name} find jobs for you` : "Let ChatGPT or Claude find jobs for you"}</span>
        </p>
        <div className="hc-tabs" role="group" aria-label="Your agent">
          {AGENTS.map((one, index) => (
            <button key={one.id} type="button" data-agent={one.id} aria-label={one.name} title={one.name} aria-pressed={index === at} hidden={index >= FIRST && !wide}
              onPointerOver={(event) => over(event, () => choose(index))} onPointerOut={stop} onClick={() => { stop(); choose(index); }}>
              {one.id === "other" ? <svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M9 2v14M2 9h14" /></svg> : <AppMark id={one.id} size={19} />}
            </button>
          ))}
          <button type="button" aria-label="More agents" title="More agents" hidden={wide}
            onPointerOver={(event) => over(event, show)} onPointerOut={stop} onClick={openByKey}>
            <svg width="19" height="19" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M2 8.5h3v3H2zM8.5 8.5h3v3h-3zM15 8.5h3v3h-3z" /></svg>
          </button>
        </div>
      </div>
      <div className="hc-bar">
        <p className="hc-say" role="status">
          <span key={`${agent.id}-${result}`} ref={text}>
            {result === "copied" ? <>{agent.done} <a href={`/connect#${agent.id}`}>All steps</a></>
              : result === "blocked" ? agent.copy
              : agent.code ? <code>{agent.say}</code> : agent.say}
          </span>
        </p>
        {agent.href
          ? <a className="hc-go" href={agent.href} target="_blank" rel="noopener" onClick={copy}>{agent.action}</a>
          : <button type="button" className="hc-go" onClick={copy}>{agent.action}</button>}
      </div>
    </section>
  );
}
