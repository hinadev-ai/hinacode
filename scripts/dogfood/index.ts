import { execFileSync, spawn, spawnSync } from "node:child_process"
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { homedir, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import {
  buildsIn,
  cleanEnv,
  DogfoodError,
  foldersIn,
  parseCommand,
  PROFILE_FILE,
  profileName,
  profileToReset,
  type PullRequest,
  refuseFork,
  seedSettings,
  type Target,
  USAGE,
} from "./plan.ts"

interface Version {
  readonly commit: string
  readonly label: string
}

const checkout = resolve(import.meta.dirname, "../..")
const ownFolder = (path: string) => {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  return realpathSync(path)
}
const root = ownFolder(join(homedir(), ".hinacode-dogfood"))
const builds = ownFolder(join(root, "builds"))
const profiles = ownFolder(join(root, "profiles"))
const worktrees = ownFolder(join(root, "worktrees"))
const lock = join(root, "build.lock")
const buildLog = join(root, "build.log")
const BUILT_FILE = ".dogfood-built"
const START_TIMEOUT_MS = 60_000
const LOG_TAIL_LINES = 25

const env = cleanEnv(process.env)
for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name]

const run = (command: string, args: ReadonlyArray<string>, extra: Record<string, string> = {}) =>
  execFileSync(command, args, {
    cwd: checkout,
    env: { ...env, ...extra },
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim()

const firstLine = (error: unknown) => {
  const { stderr, message } = error as Error & { stderr?: string }
  return (stderr?.trim() || message).split("\n")[0]
}

const short = (commit: string) => commit.slice(0, 7)
const buildOf = (commit: string) => join(builds, commit)
const isBuilt = (commit: string) => existsSync(join(buildOf(commit), BUILT_FILE))
const chromiumOf = (profile: string) => join(profiles, profile, "chromium")

const processes = () => execFileSync("ps", ["-axww", "-o", "command="], { encoding: "utf8" }).split("\n")
const isBuildRunning = (commit: string) => processes().some((line) => line.includes(buildOf(commit)))
const isProfileRunning = (profile: string) =>
  processes().some((line) => `${line} `.includes(`--user-data-dir=${chromiumOf(profile)} `))

const lastVersion = (profile: string): Version | undefined => {
  const path = join(profiles, profile, PROFILE_FILE)
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Version) : undefined
}

const currentBranch = () => run("git", ["branch", "--show-current"]) || "detached"

const snapshotCheckout = () => {
  const head = run("git", ["rev-parse", "HEAD"])
  const folder = mkdtempSync(join(tmpdir(), "hinacode-dogfood-"))
  try {
    const index = join(folder, "index")
    copyFileSync(resolve(checkout, run("git", ["rev-parse", "--git-path", "index"])), index)
    run("git", ["add", "--all"], { GIT_INDEX_FILE: index })
    const tree = run("git", ["write-tree"], { GIT_INDEX_FILE: index })
    if (tree === run("git", ["rev-parse", "HEAD^{tree}"])) return { commit: head, changed: false }
    const date = run("git", ["show", "-s", "--format=%cI", "HEAD"])
    const commit = run("git", ["commit-tree", tree, "-p", head, "-m", "chore: dogfood snapshot"], {
      GIT_AUTHOR_NAME: "dogfood",
      GIT_AUTHOR_EMAIL: "dogfood@localhost",
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: "dogfood",
      GIT_COMMITTER_EMAIL: "dogfood@localhost",
      GIT_COMMITTER_DATE: date,
    })
    return { commit, changed: true }
  } finally {
    rmSync(folder, { recursive: true })
  }
}

const findRemote = (target: Exclude<Target, { kind: "local" }>): Version => {
  if (target.kind === "main") {
    const commit = run("git", ["ls-remote", "origin", "refs/heads/main"]).split("\t")[0]
    if (!commit) throw new Error("origin has no main branch")
    return { commit, label: `main ${short(commit)}` }
  }
  const repository = run("git", ["remote", "get-url", "origin"])
  const fields = "number,headRefName,headRefOid,isCrossRepository"
  const pullRequest = JSON.parse(
    run("gh", ["pr", "view", String(target.number), "--repo", repository, "--json", fields]),
  ) as PullRequest
  refuseFork(pullRequest)
  const { headRefOid: commit, headRefName } = pullRequest
  return { commit, label: `PR ${target.number} ${short(commit)} ${headRefName}` }
}

const findVersion = (target: Target, profile: string): Version => {
  if (target.kind === "local") {
    const { commit, changed } = snapshotCheckout()
    const head = run("git", ["rev-parse", "--short=7", "HEAD"])
    return { commit, label: `local ${head}${changed ? " + changes" : ""} ${currentBranch()}` }
  }
  try {
    const version = findRemote(target)
    if (!isBuilt(version.commit)) {
      console.log(`Fetching ${version.label}`)
      run("git", ["fetch", "--no-tags", "--no-write-fetch-head", "--refmap=", "origin", version.commit])
    }
    return version
  } catch (error) {
    if (error instanceof DogfoodError) throw error
    const last = lastVersion(profile)
    if (last === undefined || !isBuilt(last.commit))
      throw new DogfoodError(`Could not get ${profile} from GitHub: ${firstLine(error)}`, { cause: error })
    console.warn(`Could not reach GitHub: ${firstLine(error)}\nOpening the last build instead, which may be old.`)
    return last
  }
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const withLock = (work: () => void) => {
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"))
    if (pid > 0 && isAlive(pid)) throw new DogfoodError(`Another pnpm dogfood is building or cleaning (pid ${pid}).`)
    rmSync(lock)
  }
  writeFileSync(lock, String(process.pid), { flag: "wx" })
  try {
    work()
  } finally {
    rmSync(lock)
  }
}

const removeBuild = (commit: string) => {
  const build = buildOf(commit)
  if (!buildsIn(builds).includes(commit)) throw new DogfoodError(`${build} is not a build folder, so it stays.`)
  try {
    const repository = run("git", ["-C", build, "rev-parse", "--path-format=absolute", "--git-common-dir"])
    if (dirname(repository) !== build) run("git", ["--git-dir", repository, "worktree", "remove", "--force", build])
  } catch (error) {
    console.warn(`git could not remove the worktree, deleting the folder: ${firstLine(error)}`)
  }
  rmSync(build, { recursive: true, force: true })
}

const build = ({ commit, label }: Version) =>
  withLock(() => {
    if (isBuilt(commit)) return
    const path = buildOf(commit)
    if (existsSync(path)) removeBuild(commit)
    run("git", ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--force", "--detach", path, commit])
    const log = openSync(buildLog, "w")
    try {
      const steps = [
        ["Installing packages", "pnpm", ["install", "--frozen-lockfile"]],
        ["Preparing Electron", "node", ["scripts/dev-app-identity.ts"]],
        [`Building ${label}`, "pnpm", ["build"]],
      ] as const
      for (const [title, command, args] of steps) {
        console.log(title)
        const { status, error } = spawnSync(command, args, { cwd: path, env, stdio: ["ignore", log, log] })
        if (status === 0) continue
        const tail = readFileSync(buildLog, "utf8").trimEnd().split("\n").slice(-LOG_TAIL_LINES).join("\n")
        removeBuild(commit)
        throw new DogfoodError(
          `${title} failed${error ? `: ${error.message}` : ""}. Nothing was opened.\n\n${tail}\n\nFull log: ${buildLog}`,
        )
      }
      writeFileSync(join(path, BUILT_FILE), "")
    } finally {
      closeSync(log)
    }
  })

const storedWorktreeRoot = (path: string) => {
  try {
    return (JSON.parse(readFileSync(path, "utf8")) as { worktreeRoot?: unknown } | null)?.worktreeRoot
  } catch {
    return undefined
  }
}

const prepareSettings = (profile: string, version: Version) => {
  const path = join(profiles, profile, "settings.json")
  const worktreeRoot = join(worktrees, profile)
  const profileFile = join(profiles, profile, PROFILE_FILE)
  if (!existsSync(profileFile) && !existsSync(path)) {
    writeFileSync(profileFile, `${JSON.stringify(version)}\n`)
    writeFileSync(path, `${JSON.stringify({ ...seedSettings(profile), worktreeRoot }, null, 2)}\n`, { flag: "wx" })
  }
  if (storedWorktreeRoot(path) !== worktreeRoot)
    throw new DogfoodError(
      `Profile ${profile} does not keep its worktrees in ${worktreeRoot}, so it may hold worktrees of the installed app ` +
        `and delete them. Quit it if it is open, then run: pnpm dogfood reset ${profile}`,
    )
  writeFileSync(profileFile, `${JSON.stringify(version)}\n`)
}

const start = async (profile: string, version: Version) => {
  const data = join(profiles, profile)
  mkdirSync(data, { recursive: true, mode: 0o700 })
  if (!foldersIn(profiles).includes(profile)) throw new DogfoodError(`${data} is a link, so it was not opened.`)
  prepareSettings(profile, version)

  const path = buildOf(version.commit)
  const electron = createRequire(join(path, "package.json"))("electron") as string
  const logPath = join(data, "dogfood.log")
  const log = openSync(logPath, isProfileRunning(profile) ? "a" : "w")
  const args = [
    `--user-data-dir=${chromiumOf(profile)}`,
    ...(process.platform === "linux" ? ["--password-store=basic"] : []),
    "-r",
    join(import.meta.dirname, "label.cjs"),
    path,
  ]
  const app = spawn(electron, args, {
    cwd: homedir(),
    detached: true,
    env: {
      ...env,
      HINACODE_USER_DATA: data,
      HINACODE_SKIP_AGENT_UPDATES: "1",
      HINACODE_DOGFOOD_LABEL: version.label,
    },
    stdio: ["ignore", log, log, "ipc"],
  })
  closeSync(log)
  const outcome = await new Promise<"ready" | "slow" | number>((done, fail) => {
    app.once("error", fail)
    app.once("message", () => done("ready"))
    app.once("exit", (code) => done(code ?? 1))
    setTimeout(() => done("slow"), START_TIMEOUT_MS).unref()
  })
  if (app.connected) app.disconnect()
  app.unref()
  if (typeof outcome === "number" && outcome !== 0)
    throw new DogfoodError(`HinaCode stopped with code ${outcome}. Log: ${logPath}`)
  if (outcome === "slow") console.warn(`No window after ${START_TIMEOUT_MS / 1000} seconds. Log: ${logPath}`)
  console.log(`${outcome === 0 ? "Already open" : "Opened"}: ${version.label}\nProfile: ${data}\nLog: ${logPath}`)
  console.log(
    "Add a separate clone of a repository that the installed app also uses. In a shared folder, settling a thread stops " +
      "the other app's servers.",
  )
  console.log(`If it cannot open its data, quit it and run: pnpm dogfood reset ${profile}`)
}

const open = async (target: Target) => {
  const profile = profileName(target, target.kind === "local" ? currentBranch() : "")
  const version = findVersion(target, profile)
  const last = lastVersion(profile)
  if (last !== undefined && last.commit !== version.commit && isProfileRunning(profile))
    throw new DogfoodError(`${last.label} is still open. Quit it, then run this again to open ${version.label}.`)
  if (isBuilt(version.commit)) console.log(`Already built: ${version.label}`)
  else build(version)
  await start(profile, version)
}

const size = (path: string) => {
  const kilobytes = Number(execFileSync("du", ["-sk", path], { encoding: "utf8" }).split("\t")[0])
  return kilobytes < 1024 * 1024 ? `${Math.ceil(kilobytes / 1024)} MB` : `${(kilobytes / 1024 / 1024).toFixed(1)} GB`
}

const worktreesOf = (profile: string) =>
  foldersIn(join(worktrees, profile)).flatMap((repository) => {
    const folder = join(worktrees, profile, repository)
    return foldersIn(folder).map((name) => join(folder, name))
  })

const list = () => {
  const versions = foldersIn(profiles).map((profile) => ({ profile, last: lastVersion(profile) }))
  console.log(`Builds in ${builds}`)
  for (const commit of buildsIn(builds)) {
    const usedBy = versions.filter(({ last }) => last?.commit === commit).map(({ profile }) => profile)
    const state = isBuildRunning(commit) ? "running" : isBuilt(commit) ? "" : "unfinished"
    console.log(`  ${short(commit)}  ${size(buildOf(commit)).padStart(7)}  ${usedBy.join(", ") || "unused"}  ${state}`)
  }
  console.log(`Profiles in ${profiles}`)
  for (const { profile, last } of versions) {
    const state = isProfileRunning(profile) ? "running" : ""
    console.log(`  ${profile}  ${size(join(profiles, profile))}  ${last?.label ?? ""}  ${state}`)
  }
  console.log(`Thread worktrees in ${worktrees}`)
  for (const profile of foldersIn(worktrees))
    for (const path of worktreesOf(profile)) console.log(`  ${profile}  ${size(path)}  ${path}`)
}

const clean = () =>
  withLock(() => {
    for (const commit of buildsIn(builds)) {
      if (isBuildRunning(commit)) {
        console.log(`Kept ${short(commit)}, it is running`)
        continue
      }
      const freed = size(buildOf(commit))
      removeBuild(commit)
      console.log(`Deleted build ${short(commit)}, ${freed}`)
    }
  })

const reset = (target: Target | string) => {
  const profile =
    typeof target === "string" ? target : profileName(target, target.kind === "local" ? currentBranch() : "")
  const path = profileToReset(profiles, profile)
  if (isProfileRunning(profile)) throw new DogfoodError(`${profile} is open. Quit it first.`)
  rmSync(path, { recursive: true })
  console.log(`Deleted profile ${path}`)
  const kept = worktreesOf(profile)
  if (kept.length > 0)
    console.log(
      `Kept its thread worktrees. A new ${profile} profile takes one over, and can delete it, when you start a thread ` +
        `on its branch. Remove one with: git -C <path> worktree remove <path>\n${kept.join("\n")}`,
    )
}

try {
  const command = parseCommand(process.argv.slice(2))
  if (command.kind === "open") await open(command.target)
  else if (command.kind === "list") list()
  else if (command.kind === "clean") clean()
  else if (command.kind === "reset") reset(command.profile)
  else console.log(USAGE)
} catch (error) {
  if (!(error instanceof DogfoodError)) throw error
  console.error(error.message)
  process.exitCode = 1
}
