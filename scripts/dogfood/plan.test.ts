import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { cleanEnv, parseCommand, PROFILE_FILE, profileName, profileToReset, refuseFork, seedSettings } from "./plan.ts"

test("arguments name what to open", () => {
  assert.deepEqual(parseCommand([]), { kind: "open", target: { kind: "main" } })
  assert.deepEqual(parseCommand(["1463"]), { kind: "open", target: { kind: "pr", number: 1463 } })
  assert.deepEqual(parseCommand(["#1463"]), { kind: "open", target: { kind: "pr", number: 1463 } })
  assert.deepEqual(parseCommand(["local"]), { kind: "open", target: { kind: "local" } })
  assert.deepEqual(parseCommand(["reset", "7"]), { kind: "reset", profile: { kind: "pr", number: 7 } })
  assert.deepEqual(parseCommand(["reset", "local-feat-x-0a1b2c"]), { kind: "reset", profile: "local-feat-x-0a1b2c" })
})

test("anything else is refused", () => {
  for (const args of [
    ["0"],
    ["-1"],
    ["feat/x"],
    ["main", "7"],
    ["clean", "main"],
    ["reset"],
    ["reset", "../.hinacode"],
  ])
    assert.throws(() => parseCommand(args), /Usage:/, args.join(" "))
})

test("branches that read alike keep separate profiles, and every name can be reset", () => {
  const names = ["feat/x", "feat-x", "日本語", "UPPER_case"].map((branch) => profileName({ kind: "local" }, branch))
  assert.equal(new Set(names).size, names.length)
  for (const name of names) assert.deepEqual(parseCommand(["reset", name]), { kind: "reset", profile: name })
})

test("a profile never listens on the installed app's ports", () => {
  for (const profile of ["main", "pr-1463", "pr-24040", "local-feat-x-0a1b2c"]) {
    const { routines, remote } = seedSettings(profile)
    for (const port of [routines.port, remote.port]) assert.ok(port > 1024 && port !== 48080 && port !== 48081)
  }
})

test("a fork is refused, and so is an answer that does not say", () => {
  const pullRequest = { number: 7, headRefName: "x", headRefOid: "abc", isCrossRepository: false }
  assert.doesNotThrow(() => refuseFork(pullRequest))
  assert.throws(() => refuseFork({ ...pullRequest, isCrossRepository: true }), /comes from a fork/)
  assert.throws(() => refuseFork({ ...pullRequest, isCrossRepository: undefined as never }), /comes from a fork/)
})

test("nothing from a surrounding HinaCode reaches the app", () => {
  const env = {
    PATH: "/bin",
    HINACODE_USER_DATA: "/home/a/.hinacode",
    HINACODE_MCP_URL: "http://127.0.0.1:1",
    HINACODE_MOCK_CLAUDE: "everything",
    ELECTRON_RUN_AS_NODE: "1",
    ELECTRON_OVERRIDE_DIST_PATH: "/opt/electron",
    TMPDIR: "/tmp/hc-0a1b2c/12345678",
    TMP: "/var/tmp",
    CLAUDE_CONFIG_DIR: "/home/a/.hinacode/accounts/1",
    CODEX_HOME: "/home/a/.codex-work",
  }
  assert.deepEqual(cleanEnv(env), {
    PATH: "/bin",
    HINACODE_MOCK_CLAUDE: "everything",
    TMP: "/var/tmp",
    CODEX_HOME: "/home/a/.codex-work",
  })
})

test("reset accepts only folders pnpm dogfood made", (t) => {
  const home = mkdtempSync(join(tmpdir(), "kk-dogfood-test-"))
  t.after(() => rmSync(home, { recursive: true }))
  const profiles = join(home, "profiles")
  const real = join(home, ".hinacode")
  for (const path of [join(profiles, "main"), join(profiles, "pr-2"), real]) mkdirSync(path, { recursive: true })
  writeFileSync(join(profiles, "main", PROFILE_FILE), "{}")
  writeFileSync(join(real, PROFILE_FILE), "{}")
  symlinkSync(real, join(profiles, "pr-1"))

  assert.equal(profileToReset(profiles, "main"), join(profiles, "main"))
  assert.throws(() => profileToReset(profiles, "pr-1"), /has no dogfood\.json from pnpm dogfood/)
  assert.throws(() => profileToReset(profiles, "pr-2"), /has no dogfood\.json from pnpm dogfood/)
  assert.throws(() => profileToReset(profiles, "pr-3"), /There is no profile/)
  assert.throws(() => profileToReset(profiles, "../.hinacode"), /is not a dogfood profile/)
  assert.throws(() => profileToReset(profiles, ""), /is not a dogfood profile/)
})
