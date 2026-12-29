/** The environment for a browser that opens pages of other sites: the same, without keys and tokens. */
/** @param {Record<string, string | undefined>} env @returns {Record<string, string>} */
export function browserEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name, value]) => value !== undefined && !/TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i.test(name)));
}
