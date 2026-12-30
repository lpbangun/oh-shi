import Link from "@/app/components/SiteLink";
import { ContactLink, LegalPage, LegalSection } from "@/app/home/LegalPage";
import { pageMeta } from "@/lib/page-meta";
import { DELETE_AFTER_DAYS, KEEP_ANSWERED_DAYS } from "@/lib/people/removals";
import { POOL_MONTHS, POST_DAYS } from "@/lib/people/store";

export const metadata = pageMeta({
  title: "Privacy",
  description: "What OH SHI knows about its visitors and about people who write that they are hiring, how long it keeps it, and how to have it removed.",
  path: "/privacy",
});

/** Each sentence here describes what the code does. Change the page in the same change as the code. */
export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy" changed="30 December 2026"
      lede="You can use OH SHI without an account. We set no cookies and use no advertising or analytics trackers. We do show some public facts about people who write that they are hiring, and they can have them removed.">
      <LegalSection id="visitors" title="When you visit">
        <ul>
          <li>Cloudflare runs our website. It receives your IP address and the usual technical details of each request.</li>
          <li>We read the words that you search for, to find jobs. An AI model at Cloudflare, our host, can also compare the meaning of your words with the jobs. When you search with three words or more, we can send those words and the public job facts to an AI model through OpenRouter. We send nothing else about you.</li>
          <li>When your AI app uses our connector, we get what the app sends: the search words, and filters such as a place, a pay level, years of experience, companies to leave out or &ldquo;needs a visa sponsor&rdquo;. Cloudflare also receives the IP address and the usual technical details of the app&apos;s request. We do not ask for your name, your resume or your chat. Please do not send them.</li>
          <li>To answer faster, Cloudflare keeps a copy of our pages and search answers for a short time, most of the time about 20 minutes and at most about 80 minutes. The address of a search answer holds the words and the filters of the search. The copy does not hold your IP address.</li>
          <li>To stop robots, we and Cloudflare count requests for each IP address. Cloudflare counts for one minute, and we count in memory for at most a day. We do not save the address.</li>
          <li>We do not load X or LinkedIn until you open a post. When you do, X or LinkedIn receives your IP address and can set its own cookies, under its own privacy rules.</li>
        </ul>
      </LegalSection>
      <LegalSection id="people" title="People who write that they are hiring">
        <p>
          Some people write in a public post on X or LinkedIn that their company is hiring. We show their name, job
          title, company, the roles, and links to the post and the profile. We do this so that a job seeker can write to
          the right person. We do not copy the words of the post.
        </p>
        <ul>
          <li>We find these posts through search services. An AI model, used through OpenRouter, reads the public post, the author&apos;s name and the public profile text, to see if the post is about a job at the author&apos;s own company.</li>
          <li>We show a post for {POST_DAYS} days. Then we delete the name, title and links, and keep only the company, the roles and the date.</li>
          <li>Some posts say that a company raised money. We keep the fact about the company. We do not show the link to the post, and we delete it after {POST_DAYS} days.</li>
          <li>We also keep a list that is not public: the names, account names and profile texts of public accounts that write about hiring. We use it only to find new posts. We delete a person from it after {POOL_MONTHS} months without a hiring post that we saw, or when that person asks us.</li>
          <li>We do not look for private email addresses or phone numbers, and we do not guess who a hiring manager is.</li>
        </ul>
      </LegalSection>
      <LegalSection id="photos" title="Photos and faces">
        <p>
          We do not use face recognition, and we do not collect or make fingerprints, voiceprints, face scans or other
          biometric data. We do not store profile photos. When you open a post, the photo in it comes from X or LinkedIn.
        </p>
        <p>
          We show small pictures of company home pages. If such a picture shows you, <Link href="/removal">ask us to remove it</Link>.
        </p>
      </LegalSection>
      <LegalSection id="removal" title="Remove, correct or see your details">
        <p>
          Use the <Link href="/removal">removal form</Link>. It is private, and you do not have to give a reason. We try to
          hide your details within 24 hours, and most of the time it happens at once. We delete them about{" "}
          {DELETE_AFTER_DAYS} days later. We then keep only a code that is made
          from your account name, so that our search does not add you again.
        </p>
        <p>
          You can also write to <ContactLink />, for example to ask what we know about you. Our mail
          services, Dynadot and Google (Gmail), store the emails, and a person reads them. When you ask us to delete your
          emails, we delete them in both places. If you do not see our answer, look in your spam folder.
        </p>
        <p>We delete the text of other requests from the form {KEEP_ANSWERED_DAYS} days after we answer them.</p>
      </LegalSection>
      <LegalSection id="sharing" title="Who else gets data">
        <p>
          We do not sell personal data. The companies that run our hosting, our jobs, our post search and our AI models process data for us. Everything on the public
          pages, in the API and in the agent tools can be read by anyone, so other sites can copy it. We cannot remove
          copies that others made.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
