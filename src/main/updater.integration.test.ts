import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import electronUpdater from "electron-updater"
import { afterEach, describe, expect, it, vi } from "vitest"

const appImage = (path: string, version: string) =>
  writeFileSync(path, `#!/bin/sh\nprintf '%s' ${version} > "$RAN"\n`, { mode: 0o755 })

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "kk-updater-"))
  const apps = join(root, "apps")
  const pending = join(root, "pending")
  mkdirSync(apps)
  mkdirSync(pending)
  const installed = join(apps, "HinaCode-1.0.0.AppImage")
  const download = join(pending, "HinaCode-2.0.0.AppImage")
  appImage(installed, "1.0.0")
  appImage(download, "2.0.0")
  vi.stubEnv("APPIMAGE", installed)
  vi.stubEnv("RAN", join(root, "ran"))

  const app = {
    version: "1.0.0",
    name: "HinaCode",
    isPackaged: true,
    appUpdateConfigPath: join(root, "app-update.yml"),
    userDataPath: root,
    baseCachePath: root,
    whenReady: () => Promise.resolve(),
    relaunch: () => undefined,
    quit: () => undefined,
    onQuit: () => undefined,
  }
  const updater = new electronUpdater.AppImageUpdater({ provider: "generic", url: "http://127.0.0.1" }, app)
  updater.logger = null
  Object.assign(updater, { downloadedUpdateHelper: { file: download, downloadedFileInfo: {} } })
  const errors: Array<Error> = []
  updater.on("error", (error) => errors.push(error))
  return { root, apps, installed, download, errors, install: () => updater.install(true, false) }
}

afterEach(() => vi.unstubAllEnvs())

describe.runIf(process.platform === "linux")("AppImage install", () => {
  it("installs and starts the update while PATH holds a dead mount", () => {
    const { root, apps, errors, install } = setup()
    const dead = join(root, ".mount_HinaCoDeAd12")
    symlinkSync(dead, dead)
    vi.stubEnv("PATH", `${dead}:${process.env.PATH}`)

    expect(install()).toBe(true)

    expect(errors).toStrictEqual([])
    expect(readdirSync(apps)).toStrictEqual(["HinaCode-2.0.0.AppImage"])
    expect(readFileSync(join(root, "ran"), "utf8")).toBe("2.0.0")
  })

  it("keeps the installed AppImage when the update cannot be moved into place", () => {
    const { apps, installed, download, errors, install } = setup()
    const before = readFileSync(installed, "utf8")
    mkdirSync(join(apps, "HinaCode-2.0.0.AppImage"))

    expect(install()).toBe(false)

    expect(errors).toHaveLength(1)
    expect(readFileSync(installed, "utf8")).toBe(before)
    expect(existsSync(download)).toBe(true)
    expect(readdirSync(apps)).toStrictEqual(["HinaCode-1.0.0.AppImage", "HinaCode-2.0.0.AppImage"])
  })
})
