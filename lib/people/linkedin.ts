/**
 * Public LinkedIn posts where a named person says that they are hiring.
 *
 * Search is Treg's free daily allowance only. About 9 of 10 posts that a
 * keyword search finds are recruiters, job lists, job seekers or jobs outside
 * the US and Canada, so free rules run first and the LLM reads the rest.
 */
import { countOf, type XPost } from "../radar/x-signals";

export const LINKEDIN_SEARCH = "treg.linkedin.search.posts:free";

/** Short, common phrases: a sentence-like query returns few posts. The first 18 found 58 real posts in one week (23 Dec 2026). */
export const LINKEDIN_QUERIES = [
  "raised Series A we're hiring", "hiring founding engineer our startup", "I'm hiring San Francisco startup", "hiring sales development representative",
  "I'm hiring Toronto", "we're hiring founding team San Francisco", "come work with me hiring", "I'm hiring NYC startup", "I'm hiring customer success startup",
  "hiring founding GTM", "I'm hiring a founding account executive", "hiring recruiter for our team startup first recruiter", "I'm the founder and we're hiring our first",
  "hiring first marketing hire", "hiring GTM engineer our team startup", "hiring operations generalist startup", "I'm hiring my team startup", "hiring Toronto startup founder join our team",
  "raised seed we're hiring", "I'm hiring product designer startup", "I'm hiring product manager startup", "I'm hiring Vancouver startup", "I'm hiring Austin startup", "I'm hiring Boston startup",
  // Roles that are often not on a job board yet: the writer asks people to come to them.
  "I'm hiring DM me founder", "hiring not posted yet DM me", "haven't posted this role yet", "before we post the job description hiring", "know anyone hiring our first engineer",
  "looking for a founding engineer DM me", "who should I talk to hiring first", "hiring chief of staff founder DM", "I'm looking for my first hire", "our first sales hire DM me",
  "looking for a founding designer", "hiring founding product designer", "first operations hire startup", "looking for a head of growth startup", "hiring head of marketing our startup DM me",
  "building the founding team join us", "hiring forward deployed engineer our team", "hiring founding AI engineer", "hiring machine learning engineer our startup DM", "hiring backend engineer our startup DM me",
  "I'm hiring Seattle startup", "I'm hiring Los Angeles startup", "I'm hiring Chicago startup", "I'm hiring Montreal startup", "I'm hiring remote startup founder",
];

export type LinkedInPost = XPost & {
  /** LinkedIn's own job card on the post: "Job by <company>". */
  job: { title: string; company: string } | null;
};

type RawElement = {
  linkedinUrl?: string; content?: string;
  contentAttributes?: Array<{ textLink?: string | null }> | null;
  author?: { type?: string; name?: string; linkedinUrl?: string; publicIdentifier?: string | null; info?: string | null; website?: string | null } | null;
  postedAt?: { date?: string } | null;
  article?: { link?: string } | null;
  job?: { title?: string; subtitle?: string } | null;
  repost?: unknown; repostId?: string | null;
  /** The line above a post, such as "Ann Lee reposted this". */
  header?: { text?: string | null } | null;
  engagement?: { comments?: number } | null;
};
type RoutedPost = { url?: string; text?: string; author_name?: string; author_url?: string; posted_at?: string };

const cleanUrl = (value: string) => value.split(/[?#]/)[0].replace(/\/$/, "");
/** A group post opens only for members of the group, so it is not public. */
const postId = (url: string) => (/groupPost/i.test(url) ? null : url.match(/(?:activity|share|ugcPost)[-:](\d{15,25})/)?.[1] || null);
/** "in/name", from a public profile link. Company pages give null. */
export const profileHandle = (url: string) => url.match(/linkedin\.com\/(in\/[\w%-]{3,100})/)?.[1] || null;
const BARE_LINK = /\bhttps?:\/\/[^\s)"'<>]+|\b(?:[a-z0-9-]+\.)+(?:com|ai|io|co|dev|app|tech|so|xyz|work|careers|health|bio)\b(?:\/[^\s)"'<>]*)?/gi;

export function parseLinkedInSearch(payload: unknown): LinkedInPost[] {
  const root = payload as { output?: { posts?: RoutedPost[] }; raw?: { elements?: RawElement[] } } | null;
  const raw = new Map((root?.raw?.elements || []).map((item) => [cleanUrl(item.linkedinUrl || ""), item]));
  const posts: LinkedInPost[] = [];
  for (const item of root?.output?.posts || []) {
    const url = cleanUrl(item.url || "");
    const more = raw.get(url);
    const id = postId(url);
    const handle = profileHandle(item.author_url || more?.author?.linkedinUrl || "");
    const text = more?.content || item.text || "";
    const posted = Date.parse(item.posted_at || more?.postedAt?.date || "");
    if (!id || !handle || !text || !Number.isFinite(posted) || (more?.author?.type && more.author.type !== "profile")) continue;
    // A share of another person's post: the person who can answer is not this one.
    if (more?.repost || more?.repostId || /\brepost(?:ed|s)?\b/i.test(more?.header?.text || "")) continue;
    const bio = more?.author?.info || "";
    const links = [
      ...(more?.contentAttributes || []).map((part) => part.textLink || ""), more?.article?.link || "", more?.author?.website || "",
      ...(`${text} ${bio}`.replace(/\S+@\S+/g, " ").match(BARE_LINK) || []),
    ].filter((link) => link && !/^mailto:/i.test(link)).map((link) => (/^https?:/i.test(link) ? link.replace(/^http:/i, "https:") : `https://${link}`));
    posts.push({
      id, url, text, authorHandle: handle, authorName: item.author_name || more?.author?.name || handle, authorBio: bio,
      authorWebsite: more?.author?.website || null, postedAt: new Date(posted).toISOString(), links: [...new Set(links)], isReply: false, replies: countOf(more?.engagement?.comments),
      job: more?.job?.title ? { title: more.job.title, company: (more.job.subtitle || "").replace(/^Job by /i, "") } : null,
    });
  }
  return posts;
}

const HIRING = /\bhiring\b|\blooking (?:for|to (?:hire|add))\b|\bjoin (?:us|me|our|my)\b|\bcome (?:work|build)\b|\bopen roles?\b|\b(?:growing|expanding) (?:our|my|the) .{0,40}team\b/i;
/** The author works for other companies: recruiters, agencies, lists of jobs. */
const FOR_OTHERS = /partnering with (?:an?|the|one|some|several|our|top|leading|fast|early)\b|\b(?:my|our|a) client\b|client hiring|\brecruit(?:ment|ing) (?:agency|firm|partner|consultant|specialist)|recruitment consultant|staffing|head ?hunt|executive search|talent (?:partner to|agent)|companies (?:are )?hiring|(?:startups|companies) (?:that )?(?:just )?raised|\b(?:roles|jobs) i'm (?:working|recruiting)|on behalf of/i;
const SEEKS_WORK = /open to work|#opentowork|my next (?:role|opportunity|chapter)|(?:i'm|i am) (?:actively )?looking for (?:a |my )?(?:new |next |full.time )?(?:role|job|opportunit|work)/i;
/** Places in other countries. A post that also names a US or Canada place stays for the LLM. */
const ELSEWHERE = /\bIndia\b|Bengaluru|Bangalore|Mumbai|Delhi|Gurgaon|Gurugram|Noida|\bPune\b|Hyderabad|Chennai|\bLPA\b|Lagos|Nigeria|Pakistan|Lahore|Karachi|Dubai|\bUAE\b|Philippines|Berlin|Munich|Kenya|Singapore|Sydney|Melbourne|Sweden|Stockholm|Malaysia|Bangladesh|Dhaka|Lisbon|Barcelona/i;
export const US_CANADA = /\bUSA?\b|\bU\.S\.|United States|San Francisco|\bSF\b|Bay Area|New York|\bNYC?\b|Boston|Austin|Chicago|Seattle|Los Angeles|\bLA\b|Denver|Atlanta|Miami|Texas|\bTX\b|California|\bCA\b|Canada|Toronto|Vancouver|Montr[eé]al|Ontario/;

/** Free first pass. It must keep real posts; the LLM removes the rest. */
export function mayBeHiringOnLinkedIn(post: XPost) {
  const all = `${post.text} ${post.authorBio}`.replace(/’/g, "'");
  if (!HIRING.test(post.text.replace(/’/g, "'")) || FOR_OTHERS.test(all) || SEEKS_WORK.test(all)) return false;
  return !ELSEWHERE.test(all) || US_CANADA.test(all);
}

/**
 * The post itself proves that the job is public: LinkedIn's job card, or a
 * short link that we do not open. Then a role that is missing on the board we
 * found is "unknown", never "unposted".
 */
export function pointsToJob(post: LinkedInPost) {
  return Boolean(post.job) || post.links.some((link) => /^https:\/\/(?:lnkd\.in|hubs\.ly|bit\.ly|grnh\.se|tinyurl\.com)\//i.test(link)) || /links? (?:is |are )?(?:in|below)|in (?:the )?(?:first )?comments?/i.test(post.text);
}
