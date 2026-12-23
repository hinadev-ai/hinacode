import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import { workAtRisk, workCheckLines, workCheckScript } from "./workCheck.ts"

let root: string
let home: string
let repo: string

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "init.defaultBranch=main",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )

const run = (required: ReadonlyArray<string>) =>
  execFileSync("bash", ["-c", workCheckScript(required)], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  })

const lines = (required: ReadonlyArray<string> = [repo]) => workCheckLines(run(required))!
const atRisk = (baseline: ReadonlyArray<string> = []) => workAtRisk(lines(), baseline)

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "hinacode-work-check-")))
  home = join(root, "home")
  repo = join(home, "app")
  mkdirSync(home)
  git(root, "init", "-q", "--bare", "origin.git")
  git(home, "clone", "-q", join(root, "origin.git"), "app")
  writeFileSync(join(repo, "a.txt"), "one\n")
  writeFileSync(join(repo, ".gitignore"), "build/\n")
  git(repo, "add", ".")
  git(repo, "commit", "-qm", "first")
  git(repo, "push", "-q", "origin", "HEAD")
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe("work a deleted sandbox would lose", () => {
  test("a pushed, clean checkout has none, and ignored files do not count", () => {
    mkdirSync(join(repo, "build"))
    writeFileSync(join(repo, "build/out.js"), "x")
    expect(atRisk()).toBeNull()
  })

  test("the plugin list that Codex commits in its own temporary folder does not count", () => {
    const plugins = join(home, ".codex/.tmp/plugins")
    mkdirSync(plugins, { recursive: true })
    git(plugins, "init", "-q")
    git(plugins, "commit", "-qm", "plugins", "--allow-empty")
    expect(atRisk()).toBeNull()
  })

  test("a changed file and an untracked file count as uncommitted", () => {
    writeFileSync(join(repo, "a.txt"), "two\n")
    mkdirSync(join(repo, "new dir"))
    writeFileSync(join(repo, "new dir/b.txt"), "b")
    expect(atRisk()).toEqual({ uncommitted: 2, stashes: 0, unpushed: 0 })
  })

  test("a commit on a branch that is not checked out counts until it is pushed", () => {
    git(repo, "switch", "-qc", "feat/x")
    git(repo, "commit", "-qm", "work", "--allow-empty")
    git(repo, "switch", "-q", "main")
    expect(atRisk()).toEqual({ uncommitted: 0, stashes: 0, unpushed: 1 })
    git(repo, "push", "-q", "origin", "feat/x")
    expect(atRisk()).toBeNull()
  })

  test("a stash counts", () => {
    writeFileSync(join(repo, "a.txt"), "two\n")
    git(repo, "stash", "-q")
    expect(atRisk()).toMatchObject({ stashes: 1 })
  })

  test("worktrees are checked, a branch commit is counted once, and a detached commit is found", () => {
    const worktree = join(home, ".hinacode-worktrees/app/feat-y")
    git(repo, "worktree", "add", "-qb", "feat/y", worktree)
    git(worktree, "commit", "-qm", "work", "--allow-empty")
    writeFileSync(join(worktree, "c.txt"), "c")
    expect(atRisk()).toEqual({ uncommitted: 1, stashes: 0, unpushed: 1 })
    git(worktree, "push", "-q", "origin", "feat/y")
    rmSync(join(worktree, "c.txt"))
    git(worktree, "switch", "-q", "--detach")
    git(worktree, "commit", "-qm", "detached", "--allow-empty")
    expect(atRisk()).toEqual({ uncommitted: 0, stashes: 0, unpushed: 1 })
  })

  test("a worktree outside the home folder is checked too", () => {
    const outside = join(root, "elsewhere")
    git(repo, "worktree", "add", "-q", "--detach", outside)
    expect(atRisk()).toBeNull()
    writeFileSync(join(outside, "d.txt"), "d")
    git(outside, "commit", "-qm", "work", "--allow-empty")
    expect(atRisk()).toEqual({ uncommitted: 1, stashes: 0, unpushed: 1 })
  })

  test("a commit held only by a tag counts, and a tag that came with the clone does not", () => {
    git(repo, "switch", "-q", "--detach")
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "release", "--allow-empty"], {
      cwd: repo,
      env: { ...process.env, GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" },
    })
    git(repo, "tag", "v1")
    git(repo, "switch", "-q", "main")
    git(repo, "push", "-q", "origin", "v1")
    expect(atRisk()).toBeNull()
    git(repo, "switch", "-q", "--detach")
    git(repo, "commit", "-qm", "work", "--allow-empty")
    git(repo, "tag", "wip")
    git(repo, "switch", "-q", "main")
    expect(atRisk()).toMatchObject({ unpushed: 1 })
  })

  test("a submodule's own commit counts although the parent pushed its pointer", () => {
    git(root, "init", "-q", "--bare", "lib.git")
    git(root, "clone", "-q", join(root, "lib.git"), "lib")
    git(join(root, "lib"), "commit", "-qm", "lib", "--allow-empty")
    git(join(root, "lib"), "push", "-q", "origin", "HEAD")
    git(repo, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", join(root, "lib.git"), "lib")
    const lib = join(repo, "lib")
    git(lib, "switch", "-qc", "fix")
    git(lib, "commit", "-qm", "work", "--allow-empty")
    git(repo, "commit", "-qam", "bump lib")
    git(repo, "push", "-q", "origin", "HEAD")
    expect(atRisk()).toEqual({ uncommitted: 0, stashes: 0, unpushed: 1 })
  })

  test("a worktree of a bare repository is checked with all its branches", () => {
    git(home, "clone", "-q", "--bare", join(root, "origin.git"), "bare.git")
    const bare = join(home, "bare.git")
    git(bare, "config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*")
    git(bare, "fetch", "-q", "origin")
    expect(atRisk()).toBeNull()
    git(bare, "worktree", "add", "-qb", "feat/z", join(home, "z"))
    git(join(home, "z"), "commit", "-qm", "work", "--allow-empty")
    git(join(home, "z"), "switch", "-q", "--detach", "HEAD~1")
    expect(atRisk()).toEqual({ uncommitted: 0, stashes: 0, unpushed: 1 })
  })

  test("a repository the template brought counts only once the thread changes it", () => {
    const dotfiles = join(home, ".dotfiles")
    git(home, "init", "-q", ".dotfiles")
    git(dotfiles, "commit", "-qm", "local", "--allow-empty")
    writeFileSync(join(dotfiles, "rc"), "a")
    const baseline = lines([])
    expect(atRisk(baseline)).toBeNull()
    writeFileSync(join(dotfiles, "rc"), "b")
    expect(atRisk(baseline)).toEqual({ uncommitted: 1, stashes: 0, unpushed: 1 })
  })

  test("a repository the thread made with no remote counts", () => {
    git(home, "init", "-q", "tool")
    git(join(home, "tool"), "commit", "-qm", "work", "--allow-empty")
    git(home, "init", "-q", "empty")
    expect(atRisk()).toEqual({ uncommitted: 0, stashes: 0, unpushed: 1 })
  })

  test("a check that cannot finish is not a pass", () => {
    expect(() => run([join(home, "missing")])).toThrow()
    writeFileSync(join(repo, ".git/index"), "broken")
    expect(() => run([repo])).toThrow()
    expect(workCheckLines("0\t0\t0\n")).toBeNull()
    expect(workCheckLines("")).toBeNull()
  })
})
