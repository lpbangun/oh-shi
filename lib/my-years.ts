/** The years of experience a person has, for the search word my_years. No server imports. */

/** The last step means "this many or more". */
export const MOST_YEARS = 10;

/** Up to here a person is at the start: jobs that ask for no years are marked, and senior titles without stated years stay out. */
export const START_YEARS = 2;

/**
 * A person with N years fits jobs that ask for N or up to 2 fewer; `to` is null when there is no upper limit.
 * Few postings ask for 0 years, so 0 also gives the jobs that ask for 1.
 */
export const yearsThatFit = (years: number) => ({ from: Math.max(0, years - 2), to: years >= MOST_YEARS ? null : Math.max(1, years) });
