/**
 * Public LinkedIn posts where a named person says that they are hiring.
 *
 * Search is Treg's free daily allowance only. About 9 of 10 posts that a
 * keyword search finds are recruiters, job lists, job seekers or jobs outside
 * the US and Canada, so free rules run first and the LLM reads the rest.
 */
import { countOf, type XPost } from "../radar/x-signals";

export const LINKEDIN_SEARCH = "harvestapi.linkedin.post.search:free";

export type LinkedInQuery = {
  /** LinkedIn looks for each word or "phrase". It refuses more than five OR, AND and NOT words. */
  search: string;
  /** LinkedIn's own industry codes for the author's company. */
  authorsIndustryId?: string;
  /** Words in the author's headline or job title. */
  authorKeywords?: string;
  /** Profile or company page links with commas, 10 at most. */
  profile?: string;
  authorsCompany?: string;
  /** The most pages of 50 posts to read. */
  pages: number;
};
const SOFTWARE = "4";
/** Internet, biotech, security, aviation, defence, chips, medical devices. */
const OTHER_TECH = "6,12,118,52,1,7,17";

/**
 * People write "I'm hiring", not "I'm hiring startup founder". So the words are short, and the author's industry
 * takes the place of words such as "startup". On 29 December 2026, 13 such searches found about 30 good posts of
 * that day, and only 8 of them held all the words of any of the 49 longer searches that ran before.
 */
export const LINKEDIN_QUERIES: LinkedInQuery[] = [
  { search: '"I\'m hiring"', authorsIndustryId: SOFTWARE, pages: 4 },
  { search: '"I\'m hiring"', authorsIndustryId: `${OTHER_TECH},43`, pages: 3 },
  { search: '"we\'re hiring"', authorsIndustryId: SOFTWARE, pages: 5 },
  { search: '"we\'re hiring"', authorsIndustryId: OTHER_TECH, pages: 3 },
  { search: '"join my team" OR "on my team" hiring', authorsIndustryId: SOFTWARE, pages: 1 },
  { search: 'hiring "open roles"', authorsIndustryId: SOFTWARE, pages: 2 },
  { search: "hiring", authorKeywords: '"co-founder" OR cofounder OR CEO', authorsIndustryId: SOFTWARE, pages: 2 },
  { search: '"we\'re hiring"', authorKeywords: "founder OR CEO OR CTO", pages: 2 },
  // Small companies often have no industry on LinkedIn, so these ask for words that only startups use.
  { search: 'hiring "founding engineer"', pages: 2 },
  { search: "hiring founding", authorKeywords: "founder", pages: 1 },
  { search: "hiring YC", pages: 1 },
  { search: "hiring raised seed OR \"Series A\"", pages: 1 },
  { search: '"we\'re hiring" startup "San Francisco"', pages: 1 },
  { search: '"we\'re hiring" startup "New York" OR NYC', pages: 1 },
  { search: "hiring startup Toronto OR Vancouver OR Montreal", pages: 1 },
];

const PER_SEARCH = 10;
/** Searches a day for people and for companies that we follow. With more than fits, each day reads the next part. */
const PEOPLE_SEARCHES = 6, COMPANY_SEARCHES = 10;

function partOfDay(links: string[], searches: number, day: number) {
  const groups: string[] = [];
  for (let index = 0; index < links.length; index += PER_SEARCH) groups.push(links.slice(index, index + PER_SEARCH).join(","));
  if (groups.length <= searches) return groups;
  return Array.from({ length: searches }, (_, index) => groups[(day * searches + index) % groups.length]);
}

/** New posts of people whose earlier post passed every check, and hiring posts by staff of companies on our list. */
export function followQueries(handles: string[], companyPages: string[], day: number): LinkedInQuery[] {
  const people = [...new Set(handles.filter((handle) => handle.startsWith("in/")))].sort().map((handle) => `https://www.linkedin.com/${handle}`);
  const companies = [...new Set(companyPages.map((page) => page.match(/linkedin\.com\/company\/([\w%-]+)/i)?.[1]?.toLowerCase()).filter(Boolean))].sort().map((name) => `https://www.linkedin.com/company/${name}`);
  return [
    ...partOfDay(people, PEOPLE_SEARCHES, day).map((profile) => ({ search: "hiring OR join OR role", profile, pages: 1 })),
    ...partOfDay(companies, COMPANY_SEARCHES, day).map((authorsCompany) => ({ search: '"I\'m hiring" OR "we\'re hiring" OR "my team" OR "hiring for"', authorsCompany, pages: 1 })),
  ];
}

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
/** What the search gives itself: "elements", and "error" with no elements when it failed. */
type NativeSearch = { elements?: RawElement[] | null; error?: string | null; pagination?: { totalPages?: number } | null };
type RoutedPost = { url?: string; text?: string; author_name?: string; author_url?: string; posted_at?: string };

const cleanUrl = (value: string) => value.split(/[?#]/)[0].replace(/\/$/, "");
/** A group post opens only for members of the group, so it is not public. */
const postId = (url: string) => (/groupPost/i.test(url) ? null : url.match(/(?:activity|share|ugcPost)[-:](\d{15,25})/)?.[1] || null);
/** "in/name", from a public profile link. Company pages give null. */
export const profileHandle = (url: string) => url.match(/linkedin\.com\/(in\/[\w%-]{3,100})/)?.[1] || null;
const BARE_LINK = /\bhttps?:\/\/[^\s)"'<>]+|\b(?:[a-z0-9-]+\.)+(?:com|ai|io|co|dev|app|tech|so|xyz|work|careers|health|bio)\b(?:\/[^\s)"'<>]*)?/gi;

export function parseLinkedInSearch(payload: unknown): LinkedInPost[] {
  const root = payload as { output?: { posts?: RoutedPost[] }; raw?: { elements?: RawElement[] } } & NativeSearch | null;
  const elements = root?.elements || root?.raw?.elements || [];
  const raw = new Map(elements.map((item) => [cleanUrl(item.linkedinUrl || ""), item]));
  const routed = root?.output?.posts || elements.map((item): RoutedPost => ({ url: item.linkedinUrl }));
  const posts: LinkedInPost[] = [];
  for (const item of routed) {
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

/** LinkedIn answers "200" to a search that failed. Then this gives the reason, and the search is made once more. */
export function linkedInSearchError(payload: unknown) {
  const root = payload as NativeSearch | null;
  return Array.isArray(root?.elements) ? null : root?.error || "no list of posts";
}

/** True when the next page can hold posts that are newer than the last scan. The newest posts come first. */
export function hasNextPage(payload: unknown, page: number, since: string) {
  const root = payload as NativeSearch | null;
  const dates = (root?.elements || []).map((item) => item.postedAt?.date || "").filter(Boolean).sort();
  return page < (root?.pagination?.totalPages || 1) && dates.length > 0 && dates[0] > since;
}

const HIRING = /\bhiring\b|\blooking (?:for|to (?:hire|add))\b|\bjoin (?:us|me|our|my)\b|\bcome (?:work|build)\b|\bopen roles?\b|\b(?:growing|expanding) (?:our|my|the) .{0,40}team\b/i;
/** The author works for other companies: recruiters, agencies, lists of jobs. */
const FOR_OTHERS = /partnering with (?:an?|the|one|some|several|our|top|leading|fast|early)\b|\b(?:my|our|a) client\b|client hiring|\brecruit(?:ment|ing) (?:agency|firm|partner|consultant|specialist)|recruitment consultant|staffing|head ?hunt|executive search|talent (?:partner to|agent)|companies (?:are )?hiring|(?:startups|companies) (?:that )?(?:just )?raised|\b(?:roles|jobs) i'm (?:working|recruiting)|on behalf of/i;
/** Recruiting is the author's job. Such a post never goes on the site (`whyLeftOut`), so the AI does not read it. */
const RECRUITS = /\brecruiter\b|\brecruitment\b|talent (?:acquisition|sourc|partner|specialist|scout)|\bsourcer\b|sourcing specialist|\bhead of talent\b|career coach|resume (?:writer|coach)/i;
const SEEKS_WORK = /open to work|#opentowork|my next (?:role|opportunity|chapter)|(?:i'm|i am) (?:actively )?looking for (?:a |my )?(?:new |next |full.time )?(?:role|job|opportunit|work)/i;
/** Places in other countries. A post that also names a US or Canada place stays for the LLM. */
const ELSEWHERE = /\bIndia\b|Bengaluru|Bangalore|Mumbai|Delhi|Gurgaon|Gurugram|Noida|\bPune\b|Hyderabad|Chennai|\bLPA\b|Lagos|Nigeria|Pakistan|Lahore|Karachi|Dubai|\bUAE\b|Philippines|Manila|Egypt|Cairo|Giza|Riyadh|Saudi|Amman|Rawalpindi|Islamabad|Gujranwala|Ahmedabad|Indore|Rajkot|Kolkata|Ghana|Nairobi|Berlin|Munich|Kenya|Singapore|Sydney|Melbourne|Sweden|Stockholm|Malaysia|Bangladesh|Dhaka|Lisbon|Barcelona/i;
export const US_CANADA = /\bUSA?\b|\bU\.S\.|United States|San Francisco|\bSF\b|Bay Area|New York|\bNYC?\b|Boston|Austin|Chicago|Seattle|Los Angeles|\bLA\b|Denver|Atlanta|Miami|Texas|\bTX\b|California|\bCA\b|Canada|Toronto|Vancouver|Montr[eé]al|Ontario/;

/** Free first pass. It must keep real posts; the LLM removes the rest. */
export function mayBeHiringOnLinkedIn(post: XPost) {
  const all = `${post.text} ${post.authorBio}`.replace(/’/g, "'");
  if (!HIRING.test(post.text.replace(/’/g, "'")) || FOR_OTHERS.test(all) || RECRUITS.test(post.authorBio) || SEEKS_WORK.test(all)) return false;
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
