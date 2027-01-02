import { execFile } from "node:child_process"
import { opendirSync, readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

const START = "__HINACODE_PATH_START__"
const END = "__HINACODE_PATH_END__"
const RANDOM_SUFFIX = "XXXXXX".length

const loginShellPath = async (shell: string): Promise<string | undefined> => {
  try {
    const run = execFileAsync(shell, ["-ilc", `printf '%s' ${START}; printenv PATH; printf '%s' ${END}`], {
      encoding: "utf8",
      timeout: 5000,
      killSignal: "SIGKILL",
    })
    // FIXME: an rc file that reads stdin holds startup until the timeout
    run.child.stdin?.end()
    const { stdout: output } = await run
    const start = output.indexOf(START)
    const end = output.indexOf(END, start)
    return start === -1 || end === -1 ? undefined : output.slice(start + START.length, end).trim() || undefined
  } catch {
    return undefined
  }
}

const readCache = (cacheFile: string) => {
  try {
    return readFileSync(cacheFile, "utf8").trim() || undefined
  } catch {
    return undefined
  }
}

interface PathHydration {
  readonly ready: Promise<void>
  readonly refreshed: Promise<void>
}

// FIXME: the AppImage launcher exports ARGV0, and zsh then runs every command under that name, so mise starts HinaCode
export const dropAppImageArgv0 = (env: NodeJS.ProcessEnv) => {
  if (env["APPIMAGE"] !== undefined) delete env["ARGV0"]
}

// FIXME: the kernel caches access() and stat() on an AppImage mount, so both still succeed after the mount dies
const isReadable = (dir: string) => {
  try {
    opendirSync(dir).closeSync()
    return true
  } catch {
    return false
  }
}

// FIXME: the AppImage launcher prepends its random mount folder to PATH, relaunches and the cache keep it, and a dead one fails every later command lookup with ENOTCONN
const dropStaleMounts = (entries: ReadonlyArray<string>, appDir: string | undefined) =>
  entries.filter((entry) => {
    const mount = /^.*?\/\.mount_[^/]+/.exec(entry)?.[0]
    if (mount === undefined || mount === appDir) return true
    const fromEarlierRun = mount.slice(0, -RANDOM_SUFFIX) === appDir?.slice(0, -RANDOM_SUFFIX)
    return !fromEarlierRun && isReadable(mount)
  })

// FIXME: an app opened from the Dock or Finder gets launchd's PATH, without Homebrew, mise or nvm
export const hydratePath = (env: NodeJS.ProcessEnv, cacheFile?: string): PathHydration => {
  if (process.platform === "win32") return { ready: Promise.resolve(), refreshed: Promise.resolve() }
  const inherited = dropStaleMounts((env.PATH ?? "").split(":"), env["APPDIR"])
  if (env.PATH !== undefined) env.PATH = inherited.join(":")
  const apply = (shellPath: string) => {
    const entries = dropStaleMounts([...shellPath.split(":"), ...inherited], env["APPDIR"])
    env.PATH = [...new Set(entries.filter(Boolean))].join(":")
  }
  const cached = cacheFile === undefined ? undefined : readCache(cacheFile)
  if (cached !== undefined) apply(cached)
  const refreshed = loginShellPath(env.SHELL || "/bin/zsh").then(async (shellPath) => {
    if (shellPath === undefined) return
    apply(shellPath)
    if (cacheFile !== undefined && shellPath !== cached) await writeFile(cacheFile, shellPath).catch(() => undefined)
  })
  return { ready: cached === undefined ? refreshed : Promise.resolve(), refreshed }
}
