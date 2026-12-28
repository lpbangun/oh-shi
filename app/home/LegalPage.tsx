import type { ReactNode } from "react";
import "../how-it-works/methods.css";
import "../legal.css";

/** The frame of /privacy, /terms and /removal. */
export function LegalPage({ title, lede, changed, children }: { title: string; lede: string; changed: string; children: ReactNode }) {
  return (
    <main className="hm-page">
      <div className="a-wrap">
        <header className="ph ph-roles">
          <h1 className="a-h1">{title}</h1>
          <p className="a-lede">{lede}</p>
        </header>
        <div className="lg-body">
          {children}
          <p className="a-note">Last change: {changed}</p>
        </div>
      </div>
    </main>
  );
}

export function LegalSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="hm-section" aria-labelledby={`${id}-title`}>
      <h2 className="a-h3" id={`${id}-title`}>{title}</h2>
      <div className="hm-body">{children}</div>
    </section>
  );
}

/** The public contact address. A person reads it; no program does. */
export const CONTACT_EMAIL = "hello@ohshi.work";
export const ContactLink = () => <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>;
