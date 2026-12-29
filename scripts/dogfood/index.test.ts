import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test, type TestContext } from "node:test"

const COMMIT = "a".repeat(40)
const PULL_REQUEST = { number: 7, headRefName: "feat/x", headRefOid: COMMIT, isCrossRepository: false }

const FAKE_PNPM = `[ "$1" = install ] || exit 0
mkdir -p node_modules/electron
printf '#!/bin/sh\\nexit 0\\n' > node_modules/electron/electron
chmod +x node_modules/electron/electron
echo 'module.exports = process.env.ELECTRON_OVERRIDE_DIST_PATH || require("node:path").join(__dirname, "electron")' > node_modules/electron/index.js`

const sandbox = (t: TestContext, pullRequest: object = PULL_REQUEST) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "kk-dogfood-test-")))
  t.after(() => rmSync(folder, { recursive: true }))
  const [home, checkout, bin, calls] = ["home", "checkout", "bin", "calls"].map((name) => join(folder, name)) as [
    string,
    string,
    string,
    string,
  ]
  for (const path of [home, bin, join(checkout, "scripts/dogfood")]) mkdirSync(path, { recursive: true })
  for (const file of ["index.ts", "plan.ts", "label.cjs"])
    copyFileSync(join(import.meta.dirname, file), join(checkout, "scripts/dogfood", file))
  writeFileSync(join(checkout, "package.json"), '{ "type": "module" }')
  writeFileSync(join(checkout, "scripts/dev-app-identity.ts"), "")

  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()
  const command = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${calls}'\n${body}\n`, { mode: 0o755 })
  command("git", `exec '${realGit}' "$@"`)
  command("gh", `echo '${JSON.stringify(pullRequest)}'`)
  command("pnpm", FAKE_PNPM)

  const env: Record<string, string> = {
    PATH: `${bin}${delimiter}${process.env["PATH"]}`,
    HOME: home,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  }
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync(realGit, ["-c", "user.name=a", "-c", "user.email=a@example.invalid", "-C", checkout, ...args], { env })
  git("init", "-q", "-b", "main")
  git("add", "--all")
  git("commit", "-q", "-m", "chore: start")
  git("remote", "add", "origin", checkout)

  return {
    folder,
    env,
    root: join(home, ".hinacode-dogfood"),
    calls: () => readFileSync(calls, "utf8").trim().split("\n"),
    dogfood: (...args: ReadonlyArray<string>) => {
      const script = join(checkout, "scripts/dogfood/index.ts")
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" })
      return { status, output: stdout + stderr }
    },
  }
}

const makeBuild = (builds: string, commit: string) => {
  const path = join(builds, commit)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, "work.txt"), "keep")
  return path
}

const runFrom = async (t: TestContext, path: string, ...args: ReadonlyArray<string>) => {
  const script = join(realpathSync(path), "app.cjs")
  writeFileSync(script, 'process.stdin.resume(); console.log("up")')
  const app = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "inherit"] })
  t.after(async () => {
    app.stdin.end()
    await once(app, "exit")
  })
  await once(app.stdout, "data")
}

test("a profile keeps thread worktrees out of the installed app's folder", (t) => {
  const { root, dogfood } = sandbox(t)
  const settings = join(root, "profiles/main/settings.json")
  const worktreeRoot = join(root, "worktrees/main")

  const first = dogfood()
  assert.equal(first.status, 0, first.output)
  assert.match(first.output, /separate clone/)
  assert.equal(JSON.parse(readFileSync(settings, "utf8")).worktreeRoot, worktreeRoot)

  const changed = JSON.stringify({ worktreeRoot, archive: { x: 1 } })
  writeFileSync(settings, changed)
  assert.equal(dogfood().status, 0)
  assert.equal(readFileSync(settings, "utf8"), changed)
})

test("a profile that may hold the installed app's worktrees is refused until reset", (t) => {
  const { folder, root, dogfood } = sandbox(t)
  const settings = join(root, "profiles/main/settings.json")
  assert.equal(dogfood().status, 0)
  const refused = () => {
    const { status, output } = dogfood()
    assert.equal(status, 1, output)
    assert.match(output, /pnpm dogfood reset main/)
  }
  for (const before of ["{}", '{"worktreeRoot":null}', '{"worktreeRoot":"/somewhere/else"}', "{", "null"]) {
    writeFileSync(settings, before)
    refused()
    assert.equal(readFileSync(settings, "utf8"), before)
  }
  rmSync(settings)
  refused()

  const installed = join(folder, "installed.json")
  writeFileSync(installed, "{}")
  symlinkSync(installed, settings)
  refused()
  assert.equal(readFileSync(installed, "utf8"), "{}")

  assert.equal(dogfood("reset", "main").status, 0)
  assert.equal(dogfood().status, 0)
})

test("a profile that links to other data is not opened", (t) => {
  const { folder, root, dogfood } = sandbox(t)
  const installed = join(folder, "installed")
  for (const path of [installed, join(root, "profiles")]) mkdirSync(path, { recursive: true })
  writeFileSync(join(installed, "settings.json"), "{}")
  symlinkSync(installed, join(root, "profiles/main"))
  const { status, output } = dogfood()
  assert.equal(status, 1, output)
  assert.equal(readFileSync(join(installed, "settings.json"), "utf8"), "{}")
})

test("a profile whose first start failed can be reset", (t) => {
  const { folder, root, dogfood } = sandbox(t)
  const profile = join(root, "profiles/main")
  mkdirSync(profile, { recursive: true })
  symlinkSync(join(folder, "missing"), join(profile, "settings.json"))
  assert.equal(dogfood().status, 1)
  const { status, output } = dogfood("reset", "main")
  assert.equal(status, 0, output)
  assert.equal(dogfood().status, 0)
})

test("reset keeps thread worktrees, and list shows them", (t) => {
  const { root, dogfood } = sandbox(t)
  assert.equal(dogfood().status, 0)
  const worktree = join(root, "worktrees/main/repo/feat-x-0a1b2c3d")
  mkdirSync(worktree, { recursive: true })
  assert.ok(dogfood("reset", "main").output.includes(join(root, "worktrees/main")))
  assert.ok(existsSync(worktree))
  assert.ok(dogfood("list").output.includes(worktree))
})

test("a fork is refused before anything is fetched or installed", (t) => {
  const { root, calls, dogfood } = sandbox(t, { ...PULL_REQUEST, isCrossRepository: true })
  const { status, output } = dogfood("7")
  assert.equal(status, 1)
  assert.match(output, /comes from a fork/)
  assert.deepEqual(
    calls().map((call) => call.split(" ").slice(0, 2).join(" ")),
    ["git remote", "gh pr"],
  )
  assert.equal(existsSync(join(root, "builds", COMMIT)), false)
})

for (const linked of ["home", "home/.hinacode-dogfood", "home/.hinacode-dogfood/builds"])
  test(`clean keeps a running build when ${linked} is a symlink`, async (t) => {
    const { folder, root, dogfood } = sandbox(t)
    const running = makeBuild(join(root, "builds"), COMMIT)
    const idle = makeBuild(join(root, "builds"), "b".repeat(40))
    renameSync(join(folder, linked), join(folder, "elsewhere"))
    symlinkSync(join(folder, "elsewhere"), join(folder, linked))
    await runFrom(t, running)

    const { status, output } = dogfood("clean")
    assert.equal(status, 0, output)
    assert.ok(existsSync(join(running, "work.txt")), output)
    assert.equal(existsSync(idle), false)
  })

test("the build's own Electron opens, whatever the caller's environment names", (t) => {
  const { folder, env, dogfood } = sandbox(t)
  const [other, opened] = [join(folder, "other-electron"), join(folder, "opened")]
  writeFileSync(other, `#!/bin/sh\ntouch '${opened}'\n`, { mode: 0o755 })
  env["ELECTRON_OVERRIDE_DIST_PATH"] = other
  const { status, output } = dogfood()
  assert.equal(status, 0, output)
  assert.equal(existsSync(opened), false)
})

test("clean keeps a build that another program was started with", async (t) => {
  const { folder, root, dogfood } = sandbox(t)
  const build = makeBuild(join(root, "builds"), COMMIT)
  await runFrom(t, folder, build)
  const { output } = dogfood("clean")
  assert.ok(existsSync(join(build, "work.txt")), output)
})

test("clean touches only real folders named after a commit", (t) => {
  const { folder, root, dogfood } = sandbox(t)
  const builds = join(root, "builds")
  const outside = join(folder, "outside")
  execFileSync("git", ["-C", join(folder, "checkout"), "worktree", "add", "-q", "--detach", outside])
  writeFileSync(join(outside, "work.txt"), "keep")
  const other = makeBuild(builds, "notes")
  symlinkSync(outside, join(builds, COMMIT))

  const { status, output } = dogfood("clean")
  assert.equal(status, 0, output)
  assert.ok(existsSync(join(outside, "work.txt")), output)
  assert.ok(existsSync(join(other, "work.txt")), output)
})
