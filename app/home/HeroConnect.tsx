"use client";

import { useState } from "react";
import { AGENT_INSTRUCTION, CONNECT_APPS, ONE_CLICK } from "@/lib/connect-agent";
import { AppLogo, hasLogo } from "../connect/AppLogo";
import { CopyButton } from "../connect/CopyButton";
import "./hero-connect.css";

const MAIN = ["claude", "chatgpt", "gemini"].flatMap((id) => ONE_CLICK.filter((app) => app.id === id));
/** The small logos: apps with a command to copy, and one whose link opens its own form. */
const MORE = ["claude-code", "codex", "cursor", "opencode", "pi", "openclaw", "hermes"].map((id) => {
  const link = id === "cursor" ? ONE_CLICK.find((app) => app.id === id) : undefined;
  const app = CONNECT_APPS.find((one) => one.id === id);
  return { id, name: link?.name ?? app?.name ?? id, href: link?.href, command: app?.command ?? "" };
});
type Step = { id: string; copied: boolean };

export function HeroConnect() {
  const [step, setStep] = useState<Step | null>(null);
  const choose = (id: string, text: string) => {
    const show = (copied: boolean) => setStep({ id, copied });
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => show(true), () => show(false)); else show(false);
  };
  const gemini = MAIN.find((app) => app.id === "gemini"), more = MORE.find((app) => app.id === step?.id);
  return (
    <>
      <div className="hc-main">
        {MAIN.map((app) => app.copyFirst
          ? <button key={app.id} type="button" onClick={() => choose(app.id, app.copyFirst!)}><AppLogo id={app.id} /><span>Add to {app.name}</span></button>
          : <a key={app.id} href={app.href} target="_blank" rel="noopener"><AppLogo id={app.id} /><span>{app.action}</span></a>)}
      </div>
      <ul className="hc-more" aria-label="Other apps">
        {MORE.map((app) => {
          const face = hasLogo(app.id) ? <AppLogo id={app.id} size={22} /> : app.name;
          return (
            <li key={app.id} data-name={app.name}>
              {app.href ? <a href={app.href} aria-label={`Add to ${app.name}`} onClick={() => setStep({ id: app.id, copied: false })}>{face}</a>
                : <button type="button" aria-label={`Copy the command for ${app.name}`} onClick={() => choose(app.id, app.command)}>{face}</button>}
            </li>
          );
        })}
      </ul>
      <div className="hc-line">
        {step ? <button type="button" className="hc-back" onClick={() => setStep(null)}>Back</button> : <CopyButton text={AGENT_INSTRUCTION} label="Copy the line" done="Copied" targetId="hero-instruction" />}
        <div role="status">
          {step?.id === "gemini" && gemini ? (
            <p>{step.copied ? "Link copied. " : <>Copy <code>{gemini.copyFirst}</code>. </>}<a href={gemini.href} target="_blank" rel="noopener">Open Gemini</a> and paste it under “Custom apps”. Only on a computer, in the US.</p>
          ) : more?.href ? (
            <p>{more.name} opens its form, filled in. Nothing opened? The app must be on this computer.</p>
          ) : more ? (
            <p>{step?.copied ? `Copied for ${more.name}. Paste it in your terminal:` : `For ${more.name}, copy this into your terminal:`} <code>{more.command}</code></p>
          ) : null}
        </div>
        {step ? null : <p>Any other agent: <span id="hero-instruction">{AGENT_INSTRUCTION}</span></p>}
      </div>
    </>
  );
}
