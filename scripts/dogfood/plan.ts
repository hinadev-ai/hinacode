import { createHash } from "node:crypto"
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"

export const USAGE = `Usage:
  pnpm dogfood                  open the latest origin/main
  pnpm dogfood <number>         open a pull request from this repository
  pnpm dogfood local            open this checkout, with its uncommitted changes
  pnpm dogfood list             show builds, profiles and thread worktrees with their size
  pnpm dogfood clean            delete every build that is not running, keep profiles
  pnpm dogfood reset <profile>  delete one profile: main, a number, local, or a name from list`

export type Target =
  | { readonly kind: "main" }
  | { readonly kind: "pr"; readonly number: number }
  | { readonly kind: "local" }

export type Command =
  | { readonly kind: "open"; readonly target: Target }
  | { readonly kind: "list" }
  | { readonly kind: "clean" }
  | { readonly kind: "reset"; readonly profile: Target | string }
  | { readonly kind: "help" }

export class DogfoodError extends Error {}

const PROFILE_NAME = /^(?:main|pr-[1-9]\d*|local-[a-z0-9][a-z0-9-]*)$/
export const PROFILE_FILE = "dogfood.json"
const COMMIT = /^[0-9a-f]{40}$/

const parseTarget = (word: string): Target | undefined => {
  if (word === "main" || word === "local") return { kind: word }
  const number = /^#?([1-9]\d{0,8})$/.exec(word)?.[1]
  return number === undefined ? undefined : { kind: "pr", number: Number(number) }
}

export const parseCommand = (args: ReadonlyArray<string>): Command => {
  const [first = "main", second, ...rest] = args
  const wrong = new DogfoodError(`Cannot read "${args.join(" ")}".\n\n${USAGE}`)
  if (rest.length > 0) throw wrong
  if (first === "reset") {
    if (second === undefined) throw new DogfoodError(`Name the profile to reset.\n\n${USAGE}`)
    const profile = parseTarget(second) ?? (PROFILE_NAME.test(second) ? second : undefined)
    if (profile === undefined) throw wrong
    return { kind: "reset", profile }
  }
  if (second !== undefined) throw wrong
  if (first === "list" || first === "clean") return { kind: first }
  if (first === "help" || first === "--help" || first === "-h") return { kind: "help" }
  const target = parseTarget(first)
  if (target === undefined) throw wrong
  return { kind: "open", target }
}

const shortHash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 6)

export const profileName = (target: Target, branch: string) => {
  if (target.kind === "main") return "main"
  if (target.kind === "pr") return `pr-${target.number}`
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-|-$/g, "")
  return ["local", slug, shortHash(branch)].filter((part) => part !== "").join("-")
}

export const seedSettings = (profile: string) => {
  const pullRequest = /^pr-(\d+)$/.exec(profile)?.[1]
  const port =
    profile === "main"
      ? 48180
      : pullRequest === undefined
        ? 30_000 + 2 * (Number.parseInt(shortHash(profile), 16) % 1000)
        : 20_000 + 2 * (Number(pullRequest) % 5000)
  return { routines: { bindHost: "127.0.0.1", port }, remote: { enabled: false, port: port + 1 } }
}

export const foldersIn = (path: string) =>
  existsSync(path)
    ? readdirSync(path, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? [entry.name] : []))
    : []

export const buildsIn = (path: string) => foldersIn(path).filter((name) => COMMIT.test(name))

export interface PullRequest {
  readonly number: number
  readonly headRefName: string
  readonly headRefOid: string
  readonly isCrossRepository: boolean
}

export const refuseFork = (pullRequest: PullRequest) => {
  if (pullRequest.isCrossRepository !== false)
    throw new DogfoodError(
      `Pull request ${pullRequest.number} comes from a fork, and opening it would run its code on this computer. ` +
        `Read the changes first. If you trust them, run "gh pr checkout ${pullRequest.number}" and then "pnpm dogfood local".`,
    )
}

const LAUNCH_VARIABLES = new Set([
  "ELECTRON_EXEC_PATH",
  "ELECTRON_OVERRIDE_DIST_PATH",
  "ELECTRON_RENDERER_URL",
  "ELECTRON_RUN_AS_NODE",
  "INIT_CWD",
  "NODE_ENV",
  "NODE_OPTIONS",
])
const INSTALLED_ACCOUNT = /\/\.hinacode[^/]*\/accounts\//
const AGENT_TMP = /\/hc-[0-9a-f]{6}(?:\/|$)/

export const cleanEnv = (env: Readonly<Record<string, string | undefined>>) =>
  Object.fromEntries(
    Object.entries(env).filter(([name, value]) => {
      if (name.startsWith("npm_") || LAUNCH_VARIABLES.has(name)) return false
      if (name.startsWith("HINACODE_")) return name.startsWith("HINACODE_MOCK_")
      if (["CLAUDE_CONFIG_DIR", "CODEX_HOME"].includes(name)) return !INSTALLED_ACCOUNT.test(value ?? "")
      return !(["TMPDIR", "TMP", "TEMP"].includes(name) && AGENT_TMP.test(value ?? ""))
    }),
  )

export interface Version {
  readonly commit: string
  readonly label: string
}

const isOwnFile = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile() === true

const parseVersion = (path: string): Version | undefined => {
  try {
    const stored = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<string, unknown>> | null
    const { commit, label } = stored ?? {}
    return typeof commit === "string" && COMMIT.test(commit) && typeof label === "string"
      ? { commit, label }
      : undefined
  } catch {
    return undefined
  }
}

export const readProfile = (profiles: string, name: string): { readonly last?: Version; readonly problem?: string } => {
  const path = join(profiles, name)
  const file = join(path, PROFILE_FILE)
  const found = lstatSync(path, { throwIfNoEntry: false })
  if (found === undefined) return {}
  if (!found.isDirectory()) return { problem: `${path} is a link or a file, so it stays closed.` }
  if (readdirSync(path).length === 0) return {}
  if (!PROFILE_NAME.test(name) || !isOwnFile(file))
    return {
      problem:
        `${path} has no ${PROFILE_FILE} from pnpm dogfood, so it may hold other data. ` +
        `It was not opened or deleted. Check what is in it, then move it away yourself.`,
    }
  const last = parseVersion(file)
  return last === undefined
    ? { problem: `${file} is empty or damaged. Quit ${name} if it is open, then run: pnpm dogfood reset ${name}` }
    : { last }
}

export const profileToReset = (profiles: string, name: string) => {
  const path = join(profiles, name)
  if (!PROFILE_NAME.test(name)) throw new DogfoodError(`"${name}" is not a dogfood profile.`)
  if (!existsSync(path)) throw new DogfoodError(`There is no profile ${name}. "pnpm dogfood list" shows them.`)
  const isOwnFolder = lstatSync(path).isDirectory() && realpathSync(path) === join(realpathSync(profiles), name)
  if (!isOwnFolder || !isOwnFile(join(path, PROFILE_FILE)))
    throw new DogfoodError(`${path} has no ${PROFILE_FILE} from pnpm dogfood, so it stays.`)
  return path
}
