import { pageMeta } from "@/lib/page-meta";
import { PRIVACY_NOTE } from "@/lib/connect-agent";
import { AgentGuide } from "./AgentGuide";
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
          <h1 className="a-h1">Connect your agent</h1>
          <p className="a-lede">Free. No account. Read-only.</p>
        </header>
        <AgentGuide note={PRIVACY_NOTE} />
      </div>
    </main>
  );
}
