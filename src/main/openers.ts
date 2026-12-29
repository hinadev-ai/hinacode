import { execFile, spawn } from "node:child_process"
import { access } from "node:fs/promises"
import { homedir } from "node:os"
import { delimiter, join } from "node:path"
import { nativeImage } from "electron"
import { Effect, Schema } from "effect"
import type { Opener, OpenerId, OpenTarget } from "../shared/domain.ts"
import type { SshEndpoint } from "./sshConfig.ts"

interface RemoteLauncher {
  readonly bundledCli: string
  readonly args: (host: SshEndpoint, target: Pick<OpenTarget, "path" | "kind">) => ReadonlyArray<string>
}

interface Launcher {
  readonly name: string
  readonly bundle: string | null
  readonly cli: string | null
  readonly opensFiles: boolean
  readonly remote: RemoteLauncher | null
}

const uriPath = (path: string) => {
  const rooted = /^[A-Za-z]:/.test(path) ? `/${path.replaceAll("\\", "/")}` : path
  return rooted.split("/").map(encodeURIComponent).join("/")
}

const destination = ({ host, port }: SshEndpoint) => (port === 22 ? host : `${host}:${port}`)

const vscodeRemote = (cli: string): RemoteLauncher => ({
  bundledCli: `Contents/Resources/app/bin/${cli}`,
  args: (ssh, { path, kind }) => [
    kind === "folder" ? "--folder-uri" : "--file-uri",
    `vscode-remote://ssh-remote+${encodeURIComponent(`${ssh.user}@${destination(ssh)}`)}${uriPath(path)}`,
  ],
})

const zedRemote: RemoteLauncher = {
  bundledCli: "Contents/MacOS/cli",
  args: (ssh, { path }) => [`ssh://${ssh.user}@${destination(ssh)}${uriPath(path)}`],
}

const launchers: Record<OpenerId, Launcher> = {
  vscode: {
    name: "VS Code",
    bundle: "Visual Studio Code.app",
    cli: "code",
    opensFiles: true,
    remote: vscodeRemote("code"),
  },
  cursor: { name: "Cursor", bundle: "Cursor.app", cli: "cursor", opensFiles: true, remote: vscodeRemote("cursor") },
  windsurf: {
    name: "Windsurf",
    bundle: "Windsurf.app",
    cli: "windsurf",
    opensFiles: true,
    remote: vscodeRemote("windsurf"),
  },
  zed: { name: "Zed", bundle: "Zed.app", cli: "zed", opensFiles: true, remote: zedRemote },
  sublime: { name: "Sublime Text", bundle: "Sublime Text.app", cli: "subl", opensFiles: true, remote: null },
  xcode: { name: "Xcode", bundle: "Xcode.app", cli: null, opensFiles: true, remote: null },
  terminal: { name: "Terminal", bundle: "Utilities/Terminal.app", cli: null, opensFiles: false, remote: null },
  iterm: { name: "iTerm", bundle: "iTerm.app", cli: null, opensFiles: false, remote: null },
  ghostty: { name: "Ghostty", bundle: "Ghostty.app", cli: null, opensFiles: false, remote: null },
  warp: { name: "Warp", bundle: "Warp.app", cli: null, opensFiles: false, remote: null },
}

class OpenerError extends Schema.TaggedError<OpenerError>()("OpenerError", { message: Schema.String }) {}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

const firstExisting = async (paths: ReadonlyArray<string>) => {
  for (const path of paths) if (await exists(path)) return path
  return null
}

const applicationDirs = ["/Applications", join(homedir(), "Applications"), "/System/Applications"]

const executableNames = (cli: string) => (process.platform === "win32" ? [`${cli}.cmd`, `${cli}.exe`, cli] : [cli])

const locate = (launcher: Launcher): Promise<string | null> => {
  if (process.platform === "darwin") {
    const { bundle } = launcher
    return bundle === null ? Promise.resolve(null) : firstExisting(applicationDirs.map((dir) => join(dir, bundle)))
  }
  const { cli } = launcher
  if (cli === null) return Promise.resolve(null)
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  return firstExisting(dirs.flatMap((dir) => executableNames(cli).map((name) => join(dir, name))))
}

const iconOf = async (location: string) => {
  if (process.platform !== "darwin") return null
  // FIXME: `app.getFileIcon` answers a generic placeholder for an app bundle
  const icon = await nativeImage.createThumbnailFromPath(location, { width: 64, height: 64 }).catch(() => null)
  return icon === null || icon.isEmpty() ? null : icon.toDataURL()
}

export const listOpeners: Effect.Effect<ReadonlyArray<Opener>> = Effect.promise(async () => {
  const entries = Object.entries(launchers) as Array<[OpenerId, Launcher]>
  const found = await Promise.all(
    entries.map(async ([id, launcher]): Promise<Opener | null> => {
      const location = await locate(launcher)
      if (location === null) return null
      return {
        id,
        name: launcher.name,
        opensFiles: launcher.opensFiles,
        opensRemote: launcher.remote !== null,
        icon: await iconOf(location),
      }
    }),
  )
  return found.filter((opener) => opener !== null)
})

const openBundle = (bundle: string, path: string) =>
  new Promise<void>((resolve, reject) => {
    execFile("open", ["-a", bundle, path], { timeout: 10_000, killSignal: "SIGKILL" }, (error) =>
      error ? reject(error) : resolve(),
    )
  })

const runCli = (cli: string, args: ReadonlyArray<string>) =>
  new Promise<void>((resolve, reject) => {
    const env = { ...process.env, HINACODE_INSTANCE: undefined }
    // FIXME: a `.cmd` shim only runs through the Windows shell, which joins arguments unquoted
    const child =
      process.platform === "win32"
        ? spawn(
            `"${cli}"`,
            args.map((arg) => `"${arg}"`),
            { detached: true, stdio: "ignore", shell: true, env },
          )
        : spawn(cli, args, { detached: true, stdio: "ignore", env })
    child.once("error", reject)
    child.once("spawn", () => {
      child.unref()
      resolve()
    })
  })

const launchWith = (id: OpenerId, launch: (location: string, launcher: Launcher) => Promise<void>) =>
  Effect.tryPromise({
    try: async () => {
      const launcher = launchers[id]
      const location = await locate(launcher)
      if (location === null) throw new Error(`${launcher.name} is not installed`)
      await launch(location, launcher)
    },
    catch: (cause) => new OpenerError({ message: cause instanceof Error ? cause.message : String(cause) }),
  })

export const openWith = (path: string, id: OpenerId): Effect.Effect<void, OpenerError> =>
  launchWith(id, (location) => (process.platform === "darwin" ? openBundle(location, path) : runCli(location, [path])))

export const openRemoteWith = (
  host: SshEndpoint,
  target: Pick<OpenTarget, "path" | "kind">,
  id: OpenerId,
): Effect.Effect<void, OpenerError> =>
  launchWith(id, (location, { name, remote }) => {
    if (remote === null) throw new Error(`${name} cannot open folders over SSH`)
    const cli = process.platform === "darwin" ? join(location, remote.bundledCli) : location
    return runCli(cli, remote.args(host, target))
  })
