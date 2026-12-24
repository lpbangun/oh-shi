import { pageMeta } from "@/lib/page-meta";
import { AGENT_INSTRUCTION, CONNECT_APPS, EXAMPLE_QUESTIONS, MCP_URL, PRIVACY_NOTE } from "@/lib/connect-agent";
import { AppTabs } from "./AppTabs";
import { CopyButton } from "./CopyButton";
import "./connect.css";

export const metadata = pageMeta({
  title: "Connect your agent",
  description: "Give Claude, ChatGPT, Gemini or another agent the OH SHI list of startup jobs. Free, no account, read-only.",
  path: "/connect",
});

export default function ConnectPage() {
  return (
    <main className="cn-page">
      <div className="a-wrap">
        <header className="ph ph-roles">
          <h1 className="a-h1">Connect your agent to OH SHI</h1>
          <p className="a-lede">Free. No account. Read-only.</p>
        </header>

        <section className="a-card cn-main" aria-labelledby="cn-paste">
          <div className="cn-main-head">
            <h2 className="a-h3" id="cn-paste">Copy this and paste it to your agent</h2>
            <CopyButton text={AGENT_INSTRUCTION} label="Copy" targetId="cn-instruction" primary />
          </div>
          <div className="cn-text" id="cn-instruction">{AGENT_INSTRUCTION.split("\n").map((line) => <p key={line}>{line}</p>)}</div>
          <p className="cn-note">{PRIVACY_NOTE}</p>
        </section>

        <div className="cn-grid">
          <section aria-labelledby="cn-link-title">
            <h2 className="a-h3" id="cn-link-title">Or add the link yourself</h2>
            <div className="cn-line"><code id="cn-link">{MCP_URL}</code><CopyButton text={MCP_URL} label="Copy link" targetId="cn-link" /></div>
            <AppTabs apps={CONNECT_APPS} />
          </section>
          <section aria-labelledby="cn-ask">
            <h2 className="a-h3" id="cn-ask">Then ask</h2>
            <ul className="cn-ask">{EXAMPLE_QUESTIONS.map((question) => <li key={question}>“{question}”</li>)}</ul>
          </section>
        </div>
      </div>
    </main>
  );
}
