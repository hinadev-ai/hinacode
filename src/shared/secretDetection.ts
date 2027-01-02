import { SECRET_NAME } from "./mentions.ts"

export interface DetectedSecret {
  readonly match: string
  readonly value: string
  readonly name: string
}

interface TokenRule {
  readonly name: string
  readonly pattern: RegExp
  readonly mixedCase?: boolean
}

const TOKEN_RULES: ReadonlyArray<TokenRule> = [
  { name: "ANTHROPIC_API_KEY", pattern: /\bsk-ant-[\w-]{20,}/g },
  { name: "OPENAI_API_KEY", pattern: /\bsk-(?!ant-)[\w-]{20,}/g, mixedCase: true },
  { name: "GITHUB_TOKEN", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/g },
  { name: "SLACK_TOKEN", pattern: /\bxox[abposr]-[\w-]{10,}/g },
  { name: "GOOGLE_API_KEY", pattern: /\bAIza[\w-]{35}/g },
  { name: "AWS_ACCESS_KEY_ID", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "STRIPE_SECRET_KEY", pattern: /\b[rs]k_(?:live|test)_[0-9A-Za-z]{16,}/g },
  { name: "JWT", pattern: /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{8,}/g },
  { name: "BEARER_TOKEN", pattern: /\bBearer[ \t]+(?<value>[\w.~+/-]{20,}=*)/g },
]

const ENV_PAIR =
  /^[ \t]*(?:export[ \t]+)?(?<key>[A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(?:"(?<double>[^"\n]{8,})"|'(?<single>[^'\n]{8,})'|(?<bare>[^\s"'`]{8,}))[ \t]*$/gm

const SECRET_WORDS = new Set([
  "TOKEN",
  "SECRET",
  "PASSWORD",
  "PASSWD",
  "PWD",
  "PASS",
  "CREDENTIAL",
  "CREDENTIALS",
  "APIKEY",
  "AUTH",
])
const PUBLIC_WORDS = new Set(["PUBLIC", "PUBLISHABLE"])
const KEY_VALUE_MIN_LENGTH = 16

const PLACEHOLDER =
  /example|x{4,}|\*{3,}|\.{3}|<|>|\{|\}|your[-_]|redacted|placeholder|dummy|^\$|^(?:password|changeme|secret|token|true|false|none|null|undefined)$/i

const hasLetterAndDigit = (value: string) => /[A-Za-z]/.test(value) && /\d/.test(value)

const hasMixedCase = (value: string) => /[a-z]/.test(value) && /[A-Z]/.test(value)

const isPlaceholder = (value: string) => PLACEHOLDER.test(value) || /^(.)\1*$/.test(value)

const isKnownToken = (value: string) =>
  TOKEN_RULES.some(({ pattern }) => new RegExp(`^(?:${pattern.source})$`).test(value))

const envValueIsSecret = (key: string, value: string) => {
  if (isPlaceholder(value)) return false
  if (isKnownToken(value)) return true
  const words = key.toUpperCase().split("_")
  if (words.some((word) => PUBLIC_WORDS.has(word))) return false
  if (words.some((word) => SECRET_WORDS.has(word))) return true
  return words.includes("KEY") && value.length >= KEY_VALUE_MIN_LENGTH && hasLetterAndDigit(value)
}

interface Found extends DetectedSecret {
  readonly start: number
  readonly end: number
}

const envPairs = (text: string): Array<Found> =>
  [...text.matchAll(ENV_PAIR)].flatMap((found) => {
    const { key = "", double, single, bare } = found.groups ?? {}
    const value = double ?? single ?? bare ?? ""
    if (!envValueIsSecret(key, value)) return []
    const match = found[0].trim()
    const start = found.index + found[0].indexOf(match)
    return [{ match, value, name: SECRET_NAME.test(key) ? key : "SECRET", start, end: start + match.length }]
  })

const tokens = (text: string): Array<Found> =>
  TOKEN_RULES.flatMap(({ name, pattern, mixedCase = false }) =>
    [...text.matchAll(pattern)].flatMap((found) => {
      const value = found.groups?.["value"] ?? found[0]
      if (isPlaceholder(value) || !hasLetterAndDigit(value) || (mixedCase && !hasMixedCase(value))) return []
      const start = found.index + found[0].lastIndexOf(value)
      return [{ match: value, value, name, start, end: start + value.length }]
    }),
  )

const overlaps = (a: Found, b: Found) => a.start < b.end && b.start < a.end

const uniqueName = (name: string, taken: ReadonlySet<string>) => {
  if (!taken.has(name)) return name
  let suffix = 2
  while (taken.has(`${name}_${suffix}`)) suffix++
  return `${name}_${suffix}`
}

export function detectSecrets(text: string): ReadonlyArray<DetectedSecret> {
  const kept: Array<Found> = []
  for (const found of [...envPairs(text), ...tokens(text)])
    if (!kept.some((other) => overlaps(other, found))) kept.push(found)
  const seen = new Set<string>()
  const names = new Set<string>()
  const secrets: Array<DetectedSecret> = []
  // oxlint-disable-next-line unicorn/no-array-sort -- the phone runs this on Hermes, which has no `toSorted`; the array is local.
  for (const { match, value, name } of kept.sort((a, b) => a.start - b.start)) {
    if (seen.has(match)) continue
    seen.add(match)
    const unique = uniqueName(name, names)
    names.add(unique)
    secrets.push({ match, value, name: unique })
  }
  return secrets
}

const MASK_REVEALS_FROM = 16

export const maskSecret = (value: string) =>
  value.length < MASK_REVEALS_FROM ? "••••••••" : `${value.slice(0, 4)}…${value.slice(-4)}`
