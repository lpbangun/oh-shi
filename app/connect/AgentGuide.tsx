"use client";

import { useEffect, useState } from "react";
import { AGENT_INSTRUCTION, CONNECT_APPS, EXAMPLE_QUESTIONS, MCP_URL, ONE_CLICK, type ConnectApp } from "@/lib/connect-agent";
import { AppLogo, AppMark } from "./AppLogo";
import { CopyButton } from "./CopyButton";
import { OneClickButton } from "./OneClickButton";

const GROUPS: Array<[string, ConnectApp["group"]]> = [["Apps", "app"], ["Coding tools", "tool"], ["Everything else", "other"]];

function Line({ id, text, label }: { id: string; text: string; label: string }) {
  return <div className="cn-line"><code id={id}>{text}</code><CopyButton text={text} label={label} targetId={id} /></div>;
}

/** The shortest way for this app: a command, a message or its button. An agent that is not in the list gets the line. */
function Add({ app }: { app: ConnectApp }) {
  if (app.id === "other") {
    return (
      <>
        <p>Paste this line to any agent that can open web links. There is nothing to install.</p>
        <Line id="cn-instruction" text={AGENT_INSTRUCTION} label="Copy the line" />
      </>
    );
  }
  if (app.command) {
    return (
      <>
        <p>Run this in your terminal.</p>
        <Line id={`cn-cmd-${app.id}`} text={app.command} label="Copy command" />
        {app.note ? <p className="cn-note">{app.note}</p> : null}
      </>
    );
  }
  if (app.message) {
    return (
      <>
        <p>Send this message to {app.name}.</p>
        <Line id={`cn-msg-${app.id}`} text={app.message} label="Copy message" />
        {app.note ? <p className="cn-note">{app.note}</p> : null}
      </>
    );
  }
  return <Button id={app.id} />;
}

function Button({ id }: { id: string }) {
  const one = ONE_CLICK.find((app) => app.id === id)!;
  return <><OneClickButton app={one} /><p id={`cn-one-${id}`}>{one.what}</p></>;
}

function Guide({ app, note, shown }: { app: ConnectApp; note: string; shown: boolean }) {
  return (
    <section className="cn-guide" id={`guide-${app.id}`} aria-labelledby={`cn-title-${app.id}`} hidden={!shown}>
      <h2 className="a-h2" id={`cn-title-${app.id}`}>{app.name}</h2>
      <ol className="cn-do">
        <li><h3 className="a-h3">{app.id === "other" ? "Paste one line" : app.id === "chatgpt" ? "Open a chat" : "Add OH SHI"}</h3><Add app={app} /></li>
        <li>
          <h3 className="a-h3">Ask</h3>
          <ul className="cn-ask">{EXAMPLE_QUESTIONS.map((question, index) => (
            <li key={question}><span id={`cn-ask-${app.id}-${index}`}>{question}</span><CopyButton text={question} label="Copy" targetId={`cn-ask-${app.id}-${index}`} /></li>
          ))}</ul>
        </li>
      </ol>
      {app.more ? (
        <details className="cn-more">
          <summary>{app.more.title}</summary>
          <div>
            {app.more.button ? <><Button id={app.more.button} /><p>Or add it by hand with this link:</p></> : null}
            <Line id={`cn-link-${app.id}`} text={MCP_URL} label="Copy link" />
            <ol className="cn-steps">{app.more.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            {app.more.note ? <p className="cn-note">{app.more.note}</p> : null}
          </div>
        </details>
      ) : null}
      <p className="cn-note cn-private">{note}</p>
    </section>
  );
}

/**
 * One agent at a time. The address keeps the choice (/connect#codex), so a person can send the page
 * for one agent. The page holds the steps for all agents, so an agent that reads the HTML finds them too.
 */
export function AgentGuide({ note }: { note: string }) {
  const [active, setActive] = useState(CONNECT_APPS[0].id);
  useEffect(() => {
    const read = () => { const id = location.hash.slice(1); if (CONNECT_APPS.some((app) => app.id === id)) setActive(id); };
    read();
    addEventListener("hashchange", read);
    return () => removeEventListener("hashchange", read);
  }, []);
  function choose(id: string) {
    history.replaceState(history.state, "", `#${id}`);
    setActive(id);
  }
  return (
    <div className="cn-docs">
      <nav className="cn-side" aria-label="Your agent">
        {GROUPS.map(([title, group]) => (
          <div key={group}>
            <h2>{title}</h2>
            <ul>{CONNECT_APPS.filter((one) => one.group === group).map((one) => (
              <li key={one.id}><a href={`#${one.id}`} aria-current={one.id === active || undefined} onClick={(event) => { event.preventDefault(); choose(one.id); }}>
                <span className="cn-mark"><AppMark id={one.id} size={18} /></span>{one.name}
              </a></li>
            ))}</ul>
          </div>
        ))}
      </nav>
      <label className="cn-pick">
        <span className="cn-sr">Your agent</span>
        <AppLogo id={active} />
        <select value={active} onChange={(event) => choose(event.target.value)}>
          {GROUPS.map(([title, group]) => <optgroup key={group} label={title}>{CONNECT_APPS.filter((one) => one.group === group).map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}</optgroup>)}
        </select>
      </label>
      <div>{CONNECT_APPS.map((app) => <Guide key={app.id} app={app} note={note} shown={app.id === active} />)}</div>
    </div>
  );
}
