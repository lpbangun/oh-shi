import { describeRequirements } from "./job-requirements";
import { postingPlainText } from "./pay-range";
import type { Job } from "./types";

/**
 * What the site, the API and the agent tools say about a job: facts in our own
 * words, and the link. The employer's text stays in the database, where search
 * and the rules read it, and is never shown or sent. See publicJob in data.ts.
 */

/** Tools and skills to look for: the name that we show, then other ways to write it. */
const ANY_CASE = `Python, JavaScript, TypeScript, Kotlin, Golang, Ruby on Rails, PHP, C++, C#, .NET, Objective-C, MATLAB, SystemVerilog, Verilog, VHDL
React Native, Next.js=nextjs, Node.js=nodejs=node js, Vue.js=vuejs, Django, FastAPI, GraphQL, PyTorch, TensorFlow, LangChain
SQL, PostgreSQL=postgres, MySQL, MongoDB, BigQuery, Databricks, dbt, Airflow, Kafka, Elasticsearch, ClickHouse, Tableau, Power BI=powerbi
AWS, GCP=google cloud, Azure, Kubernetes=k8s, Docker, Terraform, Linux, CI/CD, Datadog, Grafana
LLMs=llm=large language models, Machine learning, Computer vision, Reinforcement learning
Salesforce, HubSpot, Salesloft, Apollo.io, ZoomInfo, Sales Navigator, MEDDIC, MEDDPICC, Cold calling=cold calls=cold-calling, Zendesk, Marketo, Google Analytics, Google Ads, SEO
Figma, Webflow, Photoshop, After Effects, Jira, Zapier, n8n, Airtable, QuickBooks, NetSuite, SolidWorks, AutoCAD, CATIA, Altium, GD&T, SOC 2=soc2, HIPAA, GDPR`;
/** These are also ordinary words, so only this exact spelling counts. Names that mostly show up as customers (Notion, Intercom) are left out. */
const EXACT_CASE = `Java, Rust, Ruby, React=React.js=ReactJS, Scala, Angular, CUDA, JAX, RAG, ROS=ROS2=ROS 2, Snowflake, Redis, Looker, Gong, Excel, Workday, CNC, PLC=PLCs, GAAP, CPA, CAD`;

function reader(list: string, flags: string) {
  const key = (value: string) => (flags.includes("i") ? value.toLowerCase() : value).replace(/\s+/g, " ");
  const labels = new Map(list.split(/[,\n]\s*/).flatMap((entry) => {
    const [label, ...also] = entry.split("=");
    return [label, ...also].map((name) => [key(name), label] as const);
  }));
  const names = [...labels.keys()].sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+"));
  const pattern = new RegExp(`(?<![\\w@/.-])(?:${names.join("|")})(?![\\w#]|\\+\\+|\\.\\w)`, flags);
  return (text: string) => Array.from(text.matchAll(pattern), (match) => ({ at: match.index, label: labels.get(key(match[0]))! }));
}
const READERS = [reader(ANY_CASE, "gi"), reader(EXACT_CASE, "g")];
const MAX_SKILLS = 12;

/** The tools and skills that a posting names, in its own order. A company's own product is not one of them. */
export function skillsNamed(description: string | null | undefined, companyName = "") {
  if (!description) return [];
  const text = postingPlainText(description);
  const found = READERS.flatMap((read) => read(text)).sort((a, b) => a.at - b.at).map(({ label }) => label);
  const own = companyName.toLowerCase();
  return [...new Set(found)].filter((label) => !own.includes(label.toLowerCase())).slice(0, MAX_SKILLS);
}

const stated = (value: string | null | undefined) =>
  value && !/^(?:see posting|not stated|not checked yet|unknown|other|n\/a)$/i.test(value.trim()) ? value.trim() : null;

const JOB_TYPES: Array<[RegExp, string]> = [
  [/intern/i, "Internship"], [/contract|freelance|1099/i, "Contract"], [/part[\s_-]*time/i, "Part-time"],
  [/temporary|fixed[\s_-]*term/i, "Temporary"], [/full[\s_-]*time/i, "Full-time"],
];
/** Boards write one job type in many ways: "FullTime", "FULL_TIME", "fulltime_permanent". */
export function jobType(value: string | null | undefined) {
  const text = stated(value);
  if (!text) return null;
  const kinds = JOB_TYPES.filter(([pattern]) => pattern.test(text)).map(([, label]) => label);
  return kinds.length === 1 ? kinds[0] : text.replace(/_/g, " ");
}

type FactsInput = Pick<Job, "title" | "location" | "remoteStatus" | "employmentType" | "compensation">
  & Partial<Pick<Job, "visaSponsorship" | "workEligibility" | "minYearsExperience">>;

/** A short summary from the facts that we store. It uses no sentence of the employer. */
export function jobSummary(job: FactsInput, skills: string[] = []) {
  const rules = describeRequirements(job);
  const place = stated(job.location);
  const work = stated(job.remoteStatus)?.toLowerCase().replace(" (inferred)", "");
  const years = job.minYearsExperience;
  return [
    `${job.title}${place ? `, ${place}` : ""}${work && !place?.toLowerCase().includes(work) ? ` (${work})` : ""}.`,
    jobType(job.employmentType) && `${jobType(job.employmentType)}.`,
    stated(job.compensation) ? `Pay: ${job.compensation}.` : "Pay is not stated.",
    years === 0 ? "The posting says that no experience is needed." : typeof years === "number" ? `Asks for ${years}+ years of experience.` : null,
    stated(rules.visa_sponsorship) && `Visa sponsorship: ${rules.visa_sponsorship}.`,
    stated(rules.citizenship_rule) && `Who can apply: ${rules.citizenship_rule}.`,
    skills.length ? `The posting names ${skills.join(", ")}.` : null,
  ].filter(Boolean).join(" ");
}
