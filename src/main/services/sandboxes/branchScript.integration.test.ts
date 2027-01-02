import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { branchScript } from "./branchScript.ts"

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim()

describe("a repository that a snapshot already held", () => {
  let home = ""
  let seed = ""
  let app = ""

  const push = (branch: string, message: string) => {
    git(seed, "switch", "-qC", branch)
    git(seed, "commit", "-q", "--allow-empty", "-m", message)
    git(seed, "push", "-q", "origin", branch)
  }
  const prepare = (branch: string) =>
    execFileSync("bash", ["-c", branchScript("app", branch)], { env: { ...process.env, HOME: home }, stdio: "pipe" })
  const latest = () => `${git(app, "branch", "--show-current")}: ${git(app, "log", "-1", "--format=%s")}`

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "hinacode-branch-"))
    seed = join(home, "seed")
    app = join(home, "app")
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(home, "origin.git")])
    execFileSync("git", ["init", "-q", "-b", "main", seed])
    git(seed, "remote", "add", "origin", join(home, "origin.git"))
    push("main", "old main")
    push("develop", "old develop")
    execFileSync("git", ["clone", "-q", join(home, "origin.git"), app])
    git(app, "switch", "-q", "develop")
    push("develop", "new develop")
    push("feat/login", "login")
    git(app, "fetch", "-q")
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  test("starts on the pushed commit of the branch it has checked out, untracked files and all", () => {
    writeFileSync(join(app, "notes.txt"), "from the snapshot")
    prepare("develop")
    expect(latest()).toBe("develop: new develop")
  })

  test("starts on a branch it did not have", () => {
    prepare("feat/login")
    expect(latest()).toBe("feat/login: login")
  })

  test("fails instead of starting on a branch that went another way", () => {
    git(app, "commit", "-q", "--allow-empty", "-m", "only here")
    expect(() => prepare("develop")).toThrow("Not possible to fast-forward")
  })
})
