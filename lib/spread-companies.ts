export const PER_COMPANY = 3;
const BLOCK = 20;

/**
 * With hundreds of equal jobs at one large company, a first page would show only
 * that company. This gives the same jobs with at most three of one company in
 * each twenty, as long as another company has a job left; the others come later.
 * A better group is never mixed with a weaker one: "exact title" ends before
 * "words in another order" starts. A list of one company keeps its order. Only the first `need` places
 * are worked out, and they are the same for every `need`, so pages fit together.
 * With `many`, a company with no more jobs than that in its group has no limit.
 */
export function spreadCompanies<T>(groups: T[][], companyOf: (job: T) => unknown, need: number, many = 0): T[] {
  const out: T[] = [];
  let shown = new Map<unknown, number>();
  for (const group of groups) {
    const jobsOf = new Map<unknown, number>();
    for (const job of group) jobsOf.set(companyOf(job), (jobsOf.get(companyOf(job)) || 0) + 1);
    const left = group.map((job) => ({ job, company: companyOf(job) }));
    while (left.length && out.length < need) {
      if (out.length % BLOCK === 0) shown = new Map();
      const at = left.findIndex(({ company }) => jobsOf.get(company)! <= many || (shown.get(company) || 0) < PER_COMPANY);
      const [{ job, company }] = left.splice(Math.max(0, at), 1);
      out.push(job);
      shown.set(company, (shown.get(company) || 0) + 1);
    }
    out.push(...left.map(({ job }) => job));
  }
  return out;
}
