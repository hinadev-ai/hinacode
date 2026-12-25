import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { OpenerId } from "../shared/domain.ts"
import { openRemoteWith } from "./openers.ts"

vi.mock("electron", () => ({ nativeImage: {} }))

const host = { user: "dev", host: "100.64.0.2", port: 22 }

describe.skipIf(process.platform !== "linux")("openRemoteWith", () => {
  let dir = ""

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kk-openers-"))
    for (const cli of ["cursor", "zed", "subl"]) {
      writeFileSync(
        join(dir, cli),
        `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args.tmp"\nmv "${dir}/args.tmp" "${dir}/args"\n`,
      )
      chmodSync(join(dir, cli), 0o755)
    }
    vi.stubEnv("PATH", `${dir}:/usr/bin:/bin`)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  const argsFor = async (opener: OpenerId, path: string, kind: "folder" | "file", ssh = host) => {
    await Effect.runPromise(openRemoteWith(ssh, { path, kind }, opener))
    return vi.waitFor(() => readFileSync(join(dir, "args"), "utf8").trimEnd().split("\n"))
  }

  it("opens a folder through the editor's SSH remote", async () => {
    expect(await argsFor("cursor", "/home/dev/my app#1", "folder")).toStrictEqual([
      "--folder-uri",
      "vscode-remote://ssh-remote+dev%40100.64.0.2/home/dev/my%20app%231",
    ])
  })

  it("opens a file as a file, not as a folder", async () => {
    expect(await argsFor("cursor", "/home/dev/app/a.ts", "file")).toStrictEqual([
      "--file-uri",
      "vscode-remote://ssh-remote+dev%40100.64.0.2/home/dev/app/a.ts",
    ])
  })

  it("gives Zed an ssh URL", async () => {
    expect(await argsFor("zed", "/home/dev/my app", "folder")).toStrictEqual(["ssh://dev@100.64.0.2/home/dev/my%20app"])
  })

  it("names a port other than 22", async () => {
    const forwarded = { ...host, port: 19067 }
    expect(await argsFor("cursor", "/home/dev", "folder", forwarded)).toStrictEqual([
      "--folder-uri",
      "vscode-remote://ssh-remote+dev%40100.64.0.2%3A19067/home/dev",
    ])
    rmSync(join(dir, "args"))
    expect(await argsFor("zed", "/home/dev", "folder", forwarded)).toStrictEqual([
      "ssh://dev@100.64.0.2:19067/home/dev",
    ])
  })

  it("refuses an editor that has no SSH remote", async () => {
    await expect(argsFor("sublime", "/home/dev/app", "folder")).rejects.toThrow("cannot open folders over SSH")
  })
})
