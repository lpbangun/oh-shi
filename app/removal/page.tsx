import { ContactLink, LegalPage, LegalSection } from "@/app/home/LegalPage";
import { pageMeta } from "@/lib/page-meta";
import { DELETE_AFTER_DAYS, MAX_LINK, MAX_NOTE } from "@/lib/people/removals";

export const dynamic = "force-dynamic";

export const metadata = pageMeta({
  title: "Remove or correct something",
  description: "Ask OH SHI in private to remove your post, your details, a picture, or a wrong fact about your company.",
  path: "/removal",
});

const ANSWERS: Record<string, string> = {
  hidden: `Done. We do not show this person any more. We delete the records about ${DELETE_AFTER_DAYS} days from now.`,
  received: "We have your request, and a person reads it. If it is about you, we try to act within 24 hours. For all other requests we try to act within 7 days.",
  invalid: "We did not save your request. Choose what it is about, and give a link or an account name.",
  busy: "We did not save your request, because we have too many today. Try again tomorrow.",
  failed: "We did not save your request, because of a fault on our side. Try again in a few minutes.",
};

export default async function RemovalPage({ searchParams }: { searchParams: Promise<{ result?: string | string[] }> }) {
  const { result } = await searchParams;
  const answer = typeof result === "string" && Object.hasOwn(ANSWERS, result) ? ANSWERS[result] : null;
  return (
    <LegalPage title="Remove or correct something" changed="28 December 2026"
      lede="This form is private. You need no account, and you do not have to give a reason.">
      {answer ? <p className="lg-answer" id="answer" role="status">{answer}</p> : null}
      <form className="lg-form" method="post" action="/api/removal">
        <fieldset>
          <legend>What is it about?</legend>
          <label><input type="radio" name="kind" value="person" required defaultChecked /> <span>Me: a post that I wrote, or my name</span></label>
          <label><input type="radio" name="kind" value="company" /> <span>A wrong fact about my company</span></label>
          <label><input type="radio" name="kind" value="other" /> <span>My text, logo or picture, or something else</span></label>
        </fieldset>
        <div>
          <label className="lg-label" htmlFor="link">Link or account name</label>
          <input className="a-input" id="link" name="link" type="text" required minLength={2} maxLength={MAX_LINK} autoComplete="off" aria-describedby="link-help" />
          <small id="link-help">For yourself: the link to your X or LinkedIn profile or post, or your X name with @. For anything else: the page on this site.</small>
        </div>
        <div>
          <label className="lg-label" htmlFor="note">What must change? (you can leave this empty)</label>
          <textarea className="a-input" id="note" name="note" maxLength={MAX_NOTE} aria-describedby="note-help" />
          <small id="note-help">If you want an answer, write how we can reach you.</small>
        </div>
        <label className="lg-trap" aria-hidden="true">Website <input name="website" type="text" tabIndex={-1} autoComplete="off" /></label>
        <button className="a-btn" type="submit">Send in private</button>
      </form>
      <LegalSection id="next" title="What happens next">
        <ul>
          <li><b>Your post or your name:</b> we hide it at once, on the website and in the agent tools. We delete the records about {DELETE_AFTER_DAYS} days later, and our search does not add you again. If we cannot find you from your link, a person looks, and we try to do it within 24 hours.</li>
          <li><b>All other requests:</b> a person reads them. We try to act within 7 days.</li>
          <li>You can also write to <ContactLink />. The form is faster, because it can hide your post at once. A person reads the emails. If you do not see our answer, look in your spam folder.</li>
          <li>Use the first choice only for yourself, or for a person who asked you to do it.</li>
          <li>We cannot remove the post from X or LinkedIn, or copies on other sites.</li>
        </ul>
      </LegalSection>
    </LegalPage>
  );
}
