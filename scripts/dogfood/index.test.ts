import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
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
echo 'module.exports = require("node:path").join(__dirname, "electron")' > node_modules/electron/index.js`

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

  const env = {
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
    root: join(home, ".hinacode-dogfood"),
    calls: () => readFileSync(calls, "utf8").trim().split("\n"),
    dogfood: (...args: ReadonlyArray<string>) => {
      const script = join(checkout, "scripts/dogfood/index.ts")
      const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" })
      return { status, output: stdout + stderr }
    },
  }
}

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
