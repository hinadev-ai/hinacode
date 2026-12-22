import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { MACHINE_PORT, machineScript } from "./machineScript.ts"

let root: string

const bin = (name: string, body: string) => {
  const path = join(root, "bin", name)
  writeFileSync(path, `#!/bin/bash\n${body}\n`)
  chmodSync(path, 0o755)
}

const log = `echo "$(basename "$0") $*" >> "${"$"}LOG"`

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "hinacode-machine-script-"))
  mkdirSync(join(root, "bin"))
  mkdirSync(join(root, "home/.hinacode-cloud"), { recursive: true })
  writeFileSync(join(root, "home/.hinacode-cloud/environment.id"), "from-the-snapshot")
  bin("sudo", 'case "$1" in cmp) exit 0 ;; install) exit 0 ;; *) exec "$@" ;; esac')
  bin("ss", `echo "LISTEN 127.0.0.1:${MACHINE_PORT}"`)
  bin("hinacode", 'echo "pairing link"')
  bin("npm", log)
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const run = (ownState: boolean, service: "active" | "inactive") => {
  bin(
    "systemctl",
    `if [ "$1" = is-active ]; then [ -e "$ROOT/stopped" ] && exit 3; exit ${service === "active" ? 0 : 3}; fi
[ "$1" = stop ] && touch "$ROOT/stopped"
${log}`,
  )
  const script = machineScript({ devPackage: false, ownState, serveHost: null, relay: { mode: "off" } })
  const { status, stdout } = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    env: {
      PATH: `${join(root, "bin")}:${process.env["PATH"]}`,
      HOME: join(root, "home"),
      LOG: join(root, "log"),
      ROOT: root,
    },
  })
  return { status, stdout, calls: readFileSync(join(root, "log"), "utf8").trim().split("\n") }
}

const hasState = () => existsSync(join(root, "home/.hinacode-cloud"))
const INSTALL = "npm install -g hinacode@latest --allow-scripts=node-pty"

describe("the script that starts HinaCode on a sandbox", () => {
  it("gives a thread's sandbox the current HinaCode and an identity of its own", () => {
    const { status, stdout, calls } = run(true, "active")
    expect({ status, stdout }).toEqual({ status: 0, stdout: "pairing link\n" })
    expect(calls).toEqual([
      "systemctl cat hinacode",
      "systemctl stop hinacode",
      INSTALL,
      "systemctl daemon-reload",
      "systemctl enable --now hinacode",
    ])
    expect(hasState()).toBe(false)
  })

  it("leaves a machine that already runs HinaCode as it is", () => {
    const { calls } = run(false, "active")
    expect(calls).toEqual(["systemctl daemon-reload", "systemctl enable --now hinacode"])
    expect(hasState()).toBe(true)
  })

  it("updates a preinstalled HinaCode before its first start, so it does not restart itself under a clone", () => {
    const { calls } = run(false, "inactive")
    expect(calls[0]).toBe(INSTALL)
    expect(hasState()).toBe(true)
  })

  it("starts the preinstalled HinaCode when npm does not answer", () => {
    bin("npm", `${log}; exit 1`)
    expect(run(true, "active").status).toBe(0)
  })
})
