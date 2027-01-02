const SECRET_NAME =
  /(^|[-_.])(key|apikey|token|accesstoken|secret|password|passwd|pwd|auth|authorization|sig|signature|credentials?)$/i
const KNOWN_PREFIX = /^(sk|pk|rk|ghp|gho|pat|xox[abp])[-_](?=.*\d)[\w-]{12,}$/i
const RANDOM_RUN = /(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{20,}/i

const looksSecret = (value: string) => KNOWN_PREFIX.test(value) || RANDOM_RUN.test(value)

export const hasSecret = ({ pathname, searchParams }: URL) =>
  pathname.split("/").some(looksSecret) ||
  [...searchParams].some(
    ([name, value]) => SECRET_NAME.test(name.replace(/([a-z])([A-Z])/g, "$1_$2")) || looksSecret(value),
  )
