/**
 * Does the company's own job text show that it is a startup, or that it sells
 * people and hours (agency, staffing, consultancy)? Plain rules, no AI. A sign
 * counts only when it is in a good part of the jobs: then it is the company's
 * own description, not a wish for one role ("experience at a Series A startup").
 */
const INVESTOR = /(?:investors?|ventures?|capital|partners|vcs?|funds?|combinator|a16z|andreessen|horowitz|sequoia|accel|benchmark|greylock|founders fund|khosla|lightspeed|kleiner|index|bessemer|insight|general catalyst|gv|nea|softbank|tiger global|coatue|thrive|blackstone)/i;
const BACKED_BY = new RegExp(`\\b(?:backed|funded|supported) by\\b.{0,140}?\\b${INVESTOR.source}\\b`, "i");
const FUNDING = /\b(?:raised\b.{0,40}?[$€£]\s?\d|[$€£]\s?\d[\d.,]*\s?(?:m|mm|b|bn|million|billion)?\+?\b.{0,30}?\b(?:series [a-h]|seed|in (?:total )?(?:venture )?funding|raised|round)|series [a-h]\b|pre-seed|seed (?:round|funding|stage|company)|seed-(?:stage|funded)|venture[- ](?:backed|funded)|vc[- ]backed|y combinator|unicorn|well-funded)/i;
/** Clear enough to count also in a long line that names the applicant. */
const RAISED = /\b(?:we(?:['’]ve| have)?|has|have|company|recently|just) (?:\w+ ){0,2}raised\b.{0,40}?[$€£]\s?\d/i;
const SELF_STARTUP = /\b(?:(?:we(?:['’]re| are)|as|is|at) an? (?:[\w-]+,? ){0,5}(?:start-?up|scale-?up)\b|(?:early|growth)[- ]stage (?:company|start-?up|team)|(?:our|this) start-?up\b|founding team\b)/i;
/** The sentence is about the applicant, about clients, or says no. */
const NOT_ABOUT_US = /\b(?:experience|background|previous(?:ly)?|prior|worked|preferred|familiarity|clients?|you have|you['’]ve|not an? start-?up|ideally|plus|bonus|founders and)\b/i;

const AGENCY = /\b(?:(?:on behalf of |for )?(?:our|a|the) client(?:['’]s)?,? (?:is|are|in|seeks|has|a|an|located|based|who)\b|on behalf of (?:our|a) client|(?:staffing|recruitment|recruiting|talent acquisition|executive search|search|outsourcing|consulting|consultancy|professional services|advisory|design|digital|creative|marketing|advertising|media|seo) (?:agency|firm|consultancy|partner)\b|professional services platform|embedded (?:recruit|talent|partner)|(?:fractional|outsourced) (?:and (?:fractional|outsourced) )?(?:cfo|accounting|finance|hr|recruit|talent|sales|bookkeep)|(?:staff(?:ing)?|team) augmentation|client engagements?|client sites?|government contractor|systems integrator|bpo\b|call center services)/i;
/** Notes to recruiters, and wishes for the applicant. */
const NOT_AGENCY = /\b(?:unsolicited|claiming|contacted by|do(?:es)? not accept|agencies|third[- ]party|resumes?|prior|previous|background|years|experience|ideally|preferred|plus|reports? to|vendors?|manage (?:our|external)|work(?:ing)? with (?:our|external))\b/i;

/** A company that grew on its own money ("bootstrapped") names no investors, so it needs its own sign. */
const SELF_FUNDED = /\b(?:bootstrapped(?! (?:founders?|start-?ups?|companies|teams|business(?:es)?|enterprise))|self[- ]funded(?! (?:insur|employer|plan|health|group|client|customer|space|market|medical|benefit|arrangement|payer|line|and fully|or fully))|without (?:(?:raising|taking|any) ){0,2}(?:outside|external|venture|vc|institutional) (?:funding|capital|money|investment|investors)|no (?:outside|external|venture|vc) (?:investors?|funding|capital|money|investment)|never (?:raised|taken|took) (?:any )?(?:venture|outside|external|vc|funding|money|capital|a dollar)|founder[- ](?:led|owned)(?:,| and) (?:profitable|independent)|profitable (?:since|from) (?:day|year) one|profitable and (?:independent|bootstrapped|founder)|independent(?:ly owned)? and profitable)/i;
const NOT_OUR_MONEY = /\b(?:clients?|insurance|insurers?|medicare|medicaid|you have|experience|background|preferred)\b/i;

export type TextProof = { jobs: number; startup: number; agency: number; selfFunded?: number };

function sentences(text: string) {
  return text.slice(0, 50_000).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/<[^<>]+>|https?:\/\/\S+?(?=[$€£]|\d+[MB]\b|\s|$)|&[a-z]+;|&#?\w+;/gi, " ").replace(/\s+/g, " ").split(/(?<=[.!?])\s+(?=[A-Z])/);
}

export function saysStartup(text: string) {
  return sentences(text).some((line) => (RAISED.test(line) && !/\bclients?\b/i.test(line)) || (FUNDING.test(line) || BACKED_BY.test(line) || SELF_STARTUP.test(line)) && !NOT_ABOUT_US.test(line));
}

export function saysAgency(text: string) {
  return sentences(text).some((line) => AGENCY.test(line) && !NOT_AGENCY.test(line));
}

export function saysSelfFunded(text: string) {
  return sentences(text).some((line) => SELF_FUNDED.test(line) && !NOT_OUR_MONEY.test(line));
}

/** Which part of the jobs says each thing. */
export function textProof(texts: string[]): TextProof {
  const part = (count: number) => (texts.length ? count / texts.length : 0);
  return { jobs: texts.length, startup: part(texts.filter(saysStartup).length), agency: part(texts.filter(saysAgency).length), selfFunded: part(texts.filter(saysSelfFunded).length) };
}

export const ownTextSaysStartup = (proof: TextProof | undefined) => Boolean(proof && proof.startup >= 0.3);
/**
 * An agency also names the startups that it works for, so the more frequent sign
 * decides. When half of the jobs or more serve clients, the company is out in any case.
 */
export const ownTextSaysAgency = (proof: TextProof | undefined) => Boolean(proof && (proof.jobs >= 3 && proof.agency >= 0.5 || proof.agency >= 0.3 && proof.agency > proof.startup));
/** Self-funded alone also fits a family firm: some of the jobs must be startup roles too (roleMix). */
export const ownTextSaysSelfFunded = (proof: TextProof | undefined, startupRoles: number) => Boolean(proof && (proof.selfFunded ?? 0) >= 0.3 && startupRoles >= 0.25);
