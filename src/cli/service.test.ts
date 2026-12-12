import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it, test } from "@effect/vitest"
import { Effect, Exit } from "effect"
import { INSTALL_COMMAND, launchdPlist, prepareLog, serveCommand, systemdUnit, waitForCloud } from "./service.ts"

const spec = {
  command: ["/Users/k & co/.local/bin/hinacode", "serve"],
  env: { PATH: "/opt/homebrew/bin:/usr/bin", HINACODE_USER_DATA: "/Users/k & co/.hinacode-cloud" },
  home: "/Users/k & co",
}

const tempDirs: Array<string> = []
const makeTempDir = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("launchdPlist", () => {
  test("runs serve with the install's PATH and data, keeps it alive, and names its log to serve", () => {
    expect(launchdPlist(spec, "/Users/k & co/Library/Logs/hinacode/serve.log")).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>ai.hinacode.serve</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/k &amp; co/.local/bin/hinacode</string>
    <string>serve</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/bin</string>
    <key>HINACODE_USER_DATA</key>
    <string>/Users/k &amp; co/.hinacode-cloud</string>
    <key>HINACODE_SERVE_LOG</key>
    <string>/Users/k &amp; co/Library/Logs/hinacode/serve.log</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>/Users/k &amp; co</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/Users/k &amp; co/Library/Logs/hinacode/serve.log</string>
  <key>StandardErrorPath</key>
  <string>/Users/k &amp; co/Library/Logs/hinacode/serve.log</string>
</dict>
</plist>
`,
    )
  })
})

describe("systemdUnit", () => {
  test("quotes words so spaces, quotes, % and $ reach serve as written", () => {
    const unit = systemdUnit({
      command: ['/home/k "dev"/50% $HOME/hinacode', "serve"],
      env: { PATH: "/home/k/.local/bin:/usr/bin", HINACODE_USER_DATA: "/home/k/100%" },
      home: "/home/k",
    })
    expect(unit).toBe(`[Unit]
Description=HinaCode cloud

[Service]
ExecStart="/home/k \\"dev\\"/50%% $$HOME/hinacode" "serve"
Environment="PATH=/home/k/.local/bin:/usr/bin"
Environment="HINACODE_USER_DATA=/home/k/100%%"
Restart=on-failure

[Install]
WantedBy=default.target
`)
  })
})

describe("serveCommand", () => {
  const running = { sea: false, execPath: "/usr/bin/node", executable: () => true }

  it.effect("runs the npm bin script it was started from, so an update in place keeps the service working", () =>
    Effect.gen(function* () {
      expect(yield* serveCommand({ ...running, script: "/opt/homebrew/bin/hinacode" })).toStrictEqual([
        "/opt/homebrew/bin/hinacode",
        "serve",
      ])
    }),
  )

  it.effect("runs the executable itself when it is one", () =>
    Effect.gen(function* () {
      expect(
        yield* serveCommand({ ...running, sea: true, execPath: "/home/k/hinacode/hinacode", script: "serve" }),
      ).toStrictEqual(["/home/k/hinacode/hinacode", "serve"])
    }),
  )

  it.effect("refuses an npx cache path and a script that cannot run on its own", () =>
    Effect.gen(function* () {
      const npx = yield* Effect.exit(
        serveCommand({ ...running, script: "/home/k/.npm/_npx/1a2b/node_modules/.bin/hinacode" }),
      )
      const checkout = yield* Effect.exit(
        serveCommand({ ...running, script: "/src/hinacode/out/server/cli.js", executable: () => false }),
      )
      expect(Exit.isFailure(npx) && JSON.stringify(npx.cause)).toContain(INSTALL_COMMAND)
      expect(Exit.isFailure(npx) && JSON.stringify(npx.cause)).toMatch(/npm install -g/)
      expect(Exit.isFailure(checkout) && JSON.stringify(checkout.cause)).toMatch(/cannot run on its own/)
    }),
  )
})

describe("prepareLog", () => {
  test("creates the log directory 0700 and log file 0600, and tightens existing ones without truncating", async () => {
    const root = makeTempDir("hinacode-log-")
    const logDir = join(root, "Logs", "hinacode")
    const log = join(logDir, "serve.log")
    mkdirSync(logDir, { recursive: true, mode: 0o755 })
    chmodSync(logDir, 0o755)
    writeFileSync(log, "earlier line\n", { mode: 0o644 })
    chmodSync(log, 0o644)

    await prepareLog(log)

    expect(statSync(logDir).mode & 0o777).toBe(0o700)
    expect(statSync(log).mode & 0o777).toBe(0o600)
    expect(readFileSync(log, "utf8")).toBe("earlier line\n")
  })
})

describe("waitForCloud", () => {
  test("polls until the running cloud reports its pairing", async () => {
    let checks = 0
    const text = await waitForCloud({
      readPairing: async () => (++checks < 3 ? undefined : "Pair a phone"),
      readLogTail: async () => "ignored",
      attempts: 5,
      pause: async () => {},
    })
    expect(text).toBe("Pair a phone")
    expect(checks).toBe(3)
  })

  test("fails with the service log tail when the cloud never starts", async () => {
    await expect(
      waitForCloud({
        readPairing: async () => undefined,
        readLogTail: async () => "port 48081 is in use\n",
        attempts: 2,
        pause: async () => {},
      }),
    ).rejects.toThrow("the cloud did not start in 30 seconds.\nport 48081 is in use")
  })
})

describe("install.sh", () => {
  const script = resolve(import.meta.dirname, "../../site/public/install.sh")
  const target =
    process.platform === "darwin" && process.arch === "arm64"
      ? "darwin-arm64"
      : process.platform === "linux" && process.arch === "x64"
        ? "linux-x64"
        : process.platform === "linux" && process.arch === "arm64"
          ? "linux-arm64"
          : undefined

  const stageRelease = (releaseDir: string, version: string) => {
    const build = join(releaseDir, `build-${version}`)
    const app = join(build, "hinacode")
    mkdirSync(app, { recursive: true })
    const binary = join(app, "hinacode")
    writeFileSync(
      binary,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        `if [ "\${1:-}" = "--version" ]; then echo "hinacode v${version}"; exit 0; fi`,
        `if [ "\${1:-} \${2:-}" = "service install" ]; then echo "installed-service:${version}:$(dirname "$0")"; exit 0; fi`,
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    )
    const archive = `hinacode-${target}.tar.gz`
    const archivePath = join(releaseDir, archive)
    execFileSync("tar", ["-czf", archivePath, "-C", build, "hinacode"])
    const digest = createHash("sha256").update(readFileSync(archivePath)).digest("hex")
    writeFileSync(join(releaseDir, `${archive}.sha256`), `${digest}  ${archive}\n`)
    return archivePath
  }

  test.skipIf(target === undefined)(
    "verifies the checksum, swaps the installed app in place across updates, and runs hinacode service install",
    () => {
      const root = makeTempDir("hinacode-install-")
      const home = join(root, "home")
      const release = join(root, "release")
      mkdirSync(home, { recursive: true })
      mkdirSync(release, { recursive: true })
      const env = {
        ...process.env,
        HOME: home,
        XDG_DATA_HOME: join(home, ".local", "share"),
        HINACODE_RELEASE_URL: `file://${release}`,
        PATH: "/usr/local/bin:/usr/bin:/bin",
      }

      stageRelease(release, "0.3.0")
      const first = execFileSync("bash", [script], { env, encoding: "utf8" })
      expect(first).toContain("Installed hinacode v0.3.0")
      expect(first).toContain("installed-service:0.3.0:")
      expect(first).toContain(`Add ${join(home, ".local", "bin")} to your PATH`)

      stageRelease(release, "0.3.1")
      const second = execFileSync("bash", [script], {
        env: { ...env, PATH: `${join(home, ".local", "bin")}:${env.PATH}` },
        encoding: "utf8",
      })
      expect(second).toContain("Installed hinacode v0.3.1")
      expect(second).toContain("installed-service:0.3.1:")
      expect(second).not.toContain("Add ")
      expect(existsSync(join(home, ".local", "share", "hinacode", "previous"))).toBe(false)
      expect(execFileSync(join(home, ".local", "bin", "hinacode"), ["--version"], { encoding: "utf8" }).trim()).toBe(
        "hinacode v0.3.1",
      )
    },
  )

  test.skipIf(target === undefined)("rejects a tampered archive before unpacking or running anything", () => {
    const root = makeTempDir("hinacode-install-bad-")
    const home = join(root, "home")
    const release = join(root, "release")
    mkdirSync(home, { recursive: true })
    mkdirSync(release, { recursive: true })

    const archivePath = stageRelease(release, "0.3.0")
    writeFileSync(archivePath, "tampered bytes")

    expect(() =>
      execFileSync("bash", [script], {
        env: {
          ...process.env,
          HOME: home,
          XDG_DATA_HOME: join(home, ".local", "share"),
          HINACODE_RELEASE_URL: `file://${release}`,
        },
        stdio: "pipe",
      }),
    ).toThrow(/does not match its checksum/)
    expect(existsSync(join(home, ".local", "bin", "hinacode"))).toBe(false)
  })
})
