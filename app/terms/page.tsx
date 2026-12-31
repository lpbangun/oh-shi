import Link from "@/app/components/SiteLink";
import { ContactLink, LegalPage, LegalSection } from "@/app/home/LegalPage";
import { pageMeta } from "@/lib/page-meta";

export const metadata = pageMeta({
  title: "Terms",
  description: "The rules for using OH SHI, its API and its agent tools, and what we do not promise.",
  path: "/terms",
});

export default function TermsPage() {
  return (
    <LegalPage title="Terms" changed="30 December 2026" lede="These terms apply when you use the OH SHI website, API, exports or agent tools.">
      <LegalSection id="what" title="What OH SHI is">
        <p>
          OH SHI is a search service for startup jobs. Today it is free to use. It is not an employer, a recruiter or an agent of any company
          here. A company name, logo or picture on this site does not mean that the company works with us.
        </p>
      </LegalSection>
      <LegalSection id="promise" title="What we do not promise">
        <ul>
          <li>Our data comes from public sources. It can be wrong, late or incomplete. Open the original posting before you apply or decide.</li>
          <li>Scores, forecasts and industries are our own calculations. They are not facts about a company.</li>
          <li>A job that is open for a long time can have many reasons. It is not proof that the company does not want to hire.</li>
          <li>The service, its features and its price can change or stop at any time.</li>
        </ul>
      </LegalSection>
      <LegalSection id="use" title="What you must not do">
        <ul>
          <li>Do not use OH SHI to send mass messages, to harass people or to build lists of people.</li>
          <li>Do not use it to decide if a person gets a job, credit, insurance or housing.</li>
          <li>Do not send so many requests that the service becomes slow for others.</li>
        </ul>
      </LegalSection>
      <LegalSection id="rights" title="Who owns what">
        <p>
          Job descriptions, posts, company names, logos and pictures belong to their owners. Our software has the MIT
          license. Our own facts have the{" "}
          <a href="https://github.com/lpbangun/oh-shi/blob/main/DATA-LICENSE.md" target="_blank" rel="noreferrer">CC BY 4.0 license</a>,
          which does not cover names or other details of people. If something here is yours,{" "}
          <Link href="/removal">ask us to remove it</Link>.
        </p>
      </LegalSection>
      <LegalSection id="liability" title="Limit of liability">
        <p>
          We give the service &ldquo;as is&rdquo;, without a warranty of any kind. As far as the law allows, the people who
          run OH SHI are not liable for indirect loss, or for loss from a decision that you make with this data. Their
          total liability to you is at most US$100. Some laws do not allow such limits, and then those laws apply.
        </p>
      </LegalSection>
      <LegalSection id="privacy" title="Privacy and contact">
        <p>
          Read the <Link href="/privacy">privacy page</Link>. For a private request, use the{" "}
          <Link href="/removal">removal form</Link>. For anything else, write to <ContactLink />.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
