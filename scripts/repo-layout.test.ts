import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { basename, join } from "node:path"
import { test } from "node:test"
import { assertTargetedLocalE2e, configureE2eDisplay } from "../e2e/global-setup.ts"

const repoRoot = join(import.meta.dirname, "..")

test("mobile packageManager matches root packageManager", () => {
  const rootPkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as { packageManager?: string }
  const mobilePkg = JSON.parse(readFileSync(join(repoRoot, "apps/mobile/package.json"), "utf8")) as {
    packageManager?: string
  }
  assert.ok(rootPkg.packageManager)
  assert.equal(mobilePkg.packageManager, rootPkg.packageManager)
})

test("mobile ios and android directories remain untracked", () => {
  const tracked = execFileSync("git", ["-C", repoRoot, "ls-files", "apps/mobile/ios", "apps/mobile/android"], {
    encoding: "utf8",
  }).trim()
  assert.equal(tracked, "")
})

test("mobile src/app contains only Expo Router route and system files", () => {
  const files = execFileSync("git", ["-C", repoRoot, "ls-files", "apps/mobile/src/app"], { encoding: "utf8" })
    .split("\n")
    .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
  assert.ok(files.length > 0)
  for (const file of files) {
    if (basename(file).startsWith("+")) continue
    const source = readFileSync(join(repoRoot, file), "utf8")
    assert.match(
      source,
      /\bexport\s+(?:default\b|\{[^}]*\bdefault\b)/,
      `${file} in apps/mobile/src/app must export a default route or layout`,
    )
  }
})

test("local e2e guard blocks unfiltered runs and missing project scope outside CI", () => {
  assert.throws(
    () => assertTargetedLocalE2e(["node", "playwright", "test", "-c", "e2e/playwright.config.ts"], {}),
    /Refusing to run the full e2e suite/,
  )
  assert.throws(
    () => assertTargetedLocalE2e(["node", "playwright", "test", "-c", "e2e/playwright.config.ts", "archive"], {}),
    /Refusing to run the full e2e suite/,
  )
  assert.throws(
    () => assertTargetedLocalE2e(["node", "playwright", "test", "--project=desktop", "archive"], {}),
    /Refusing to run the full e2e suite/,
  )
  assert.doesNotThrow(() =>
    assertTargetedLocalE2e(
      ["node", "playwright", "test", "-c", "e2e/playwright.config.ts", "--project=parallel", "archive"],
      {},
    ),
  )
  assert.doesNotThrow(() =>
    assertTargetedLocalE2e(["node", "playwright", "test", "--project=desktop", "--no-deps", "archive"], {}),
  )
  for (const args of [
    ["--project", "parallel", "desktop"],
    ["--project=parallel", "--repeat-each", "2"],
    ["--project=parallel", "--max-failures", "3", "-G", "slow"],
    ["--project=parallel", "--trace", "on"],
  ]) {
    assert.throws(() => assertTargetedLocalE2e(["node", "playwright", "test", ...args], {}), /Refusing/, args.join(" "))
  }
  for (const args of [
    ["--project=parallel", "--grep=archive"],
    ["--project=parallel", "--last-failed"],
    ["--project=parallel", "--only-changed", "main"],
    ["--project=parallel", "--repeat-each=3", "archive"],
  ]) {
    assert.doesNotThrow(() => assertTargetedLocalE2e(["node", "playwright", "test", ...args], {}), args.join(" "))
  }
  assert.doesNotThrow(() => assertTargetedLocalE2e(["node", "playwright", "test-server"], {}))
  assert.doesNotThrow(() => assertTargetedLocalE2e(["node", "playwright", "test"], { CI: "true" }))
})

test("local e2e display routing isolates Linux runs onto Xvfb :99", () => {
  const env: NodeJS.ProcessEnv = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-1" }
  configureE2eDisplay(env, "linux", true)
  assert.equal(env.DISPLAY, ":99")
  assert.equal(env.WAYLAND_DISPLAY, undefined)
  assert.equal(env.XDG_SESSION_TYPE, "x11")

  assert.throws(
    () => configureE2eDisplay({ DISPLAY: ":0" }, "linux", false),
    /Refusing to open Electron on the host display/,
  )
})
