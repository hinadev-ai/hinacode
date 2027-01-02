import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { dropAppImageArgv0, hydratePath } from "./shellPath.ts"

const fakeShell = (dir: string, path: string, gate?: string) => {
  const shell = join(dir, "shell")
  const wait = gate === undefined ? "" : `while [ ! -e '${gate}' ]; do sleep 0.01; done\n`
  writeFileSync(shell, `#!/bin/sh\n${wait}printf '%s' __HINACODE_PATH_START__ '${path}' __HINACODE_PATH_END__\n`)
  chmodSync(shell, 0o755)
  return shell
}

describe.skipIf(process.platform === "win32")("hydratePath", () => {
  it("waits for the login shell on the first launch and remembers its PATH", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kk-shell-path-"))
    const cache = join(dir, "shell-path")
    const env = { SHELL: fakeShell(dir, "/opt/homebrew/bin:/usr/bin"), PATH: "/usr/bin:/bin" }

    await hydratePath(env, cache).ready

    expect(env.PATH).toBe("/opt/homebrew/bin:/usr/bin:/bin")
    expect(readFileSync(cache, "utf8")).toBe("/opt/homebrew/bin:/usr/bin")
  })

  it("starts from the remembered PATH and refreshes it from the login shell in the background", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kk-shell-path-"))
    const cache = join(dir, "shell-path")
    const gate = join(dir, "gate")
    writeFileSync(cache, "/old/nvm/bin:/usr/bin")
    const env = { SHELL: fakeShell(dir, "/new/nvm/bin:/usr/bin", gate), PATH: "/usr/bin:/bin" }

    const { ready, refreshed } = hydratePath(env, cache)
    await ready
    expect(env.PATH).toBe("/old/nvm/bin:/usr/bin:/bin")

    writeFileSync(gate, "")
    await refreshed
    expect(env.PATH).toBe("/new/nvm/bin:/usr/bin:/bin")
    expect(readFileSync(cache, "utf8")).toBe("/new/nvm/bin:/usr/bin")
  })

  it("drops the mount folders of earlier AppImage runs and keeps every other entry in order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kk-shell-path-"))
    const cache = join(dir, "shell-path")
    const mount = (name: string) => join(dir, `.mount_${name}`)
    const launcher = (name: string) => `${mount(name)}:${mount(name)}/usr/sbin`
    const stale = Array.from({ length: 80 }, (_, run) => launcher(`HinaCo${String(run).padStart(6, "0")}`))
    const current = launcher("HinaCoNow123")
    const otherApp = `${mount("EditorAbC123")}/bin`
    mkdirSync(mount("HinaCo000000"))
    mkdirSync(mount("EditorAbC123"))
    writeFileSync(cache, ["/cached/bin", ...stale, "/usr/bin"].join(":"))
    const env = {
      APPDIR: mount("HinaCoNow123"),
      SHELL: fakeShell(dir, ["/user/bin", ...stale, otherApp, "/usr/bin"].join(":")),
      PATH: [current, ...stale, "/usr/bin", "/bin"].join(":"),
    }

    const { ready, refreshed } = hydratePath(env, cache)
    await ready
    expect(env.PATH).toBe(`/cached/bin:/usr/bin:${current}:/bin`)

    await refreshed
    expect(env.PATH).toBe(`/user/bin:${otherApp}:/usr/bin:${current}:/bin`)
  })

  it("drops a dead mount before the login shell runs, whichever AppImage left it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kk-shell-path-"))
    const dead = join(dir, ".mount_EditorDeAd12")
    writeFileSync(dead, "passes existsSync and cannot be opened as a folder, like a dead FUSE mount")
    const env = { SHELL: join(dir, "missing-shell"), PATH: `${dead}:${dead}/usr/sbin:/usr/bin` }

    const { refreshed } = hydratePath(env)
    expect(env.PATH).toBe("/usr/bin")
    await refreshed
    expect(env.PATH).toBe("/usr/bin")
  })
})

describe("dropAppImageArgv0", () => {
  it("removes the name the AppImage launcher exports, so zsh does not run every command under it", () => {
    const env = { APPIMAGE: "/opt/HinaCode.AppImage", ARGV0: "/usr/local/bin/hinacode", PATH: "/usr/bin" }
    dropAppImageArgv0(env)
    expect(env).toStrictEqual({ APPIMAGE: "/opt/HinaCode.AppImage", PATH: "/usr/bin" })
  })

  it("leaves an ARGV0 the user set outside an AppImage", () => {
    const env = { ARGV0: "emacs" }
    dropAppImageArgv0(env)
    expect(env).toStrictEqual({ ARGV0: "emacs" })
  })
})
