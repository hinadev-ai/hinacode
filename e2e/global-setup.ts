import { execSync } from "node:child_process"
import { existsSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { projectRoot } from "./support/app.ts"

const SKIPPED_DIRS = new Set(["paraglide", "node_modules"])
const isTest = (name: string) => name.endsWith(".test.ts")

const newestMtime = (dir: string): number =>
  readdirSync(dir, { withFileTypes: true }).reduce((newest, entry) => {
    if (entry.isDirectory())
      return SKIPPED_DIRS.has(entry.name) ? newest : Math.max(newest, newestMtime(join(dir, entry.name)))
    return isTest(entry.name) ? newest : Math.max(newest, statSync(join(dir, entry.name)).mtimeMs)
  }, 0)

const ensureFreshBuild = () => {
  const entry = join(projectRoot, "out/main/index.js")
  const sources = ["src", "messages", "packages"].map((dir) => newestMtime(join(projectRoot, dir)))
  const stale = !existsSync(entry) || Math.max(...sources) > statSync(entry).mtimeMs
  if (!stale) return
  console.log("e2e: building hinacode")
  execSync("pnpm build", { cwd: projectRoot, stdio: "inherit" })
}

const VALUE_FLAGS = new Set([
  "--add-reporter",
  "--browser",
  "-c",
  "--config",
  "-G",
  "--grep-invert",
  "--global-timeout",
  "-j",
  "--workers",
  "--last-failed-file",
  "--max-failures",
  "--output",
  "--repeat-each",
  "--reporter",
  "--retries",
  "--run-agents",
  "--shard",
  "--test-list-invert",
  "--timeout",
  "--trace",
  "--tsconfig",
  "--ui-host",
  "--ui-port",
  "--update-source-method",
])
const OPTIONAL_VALUE_FLAGS = new Set(["--debug", "--shuffle", "-u", "--update-snapshots"])
const FILTER_VALUE_FLAGS = new Set(["-g", "--grep", "--test-list"])
const SELECTING_FLAGS = new Set(["--ui", "--list", "--last-failed", "--only-changed"])

export const assertTargetedLocalE2e = (argv: ReadonlyArray<string>, env: NodeJS.ProcessEnv) => {
  if (env.CI || env.HINACODE_ALLOW_FULL_E2E === "1") return
  if (argv.includes("test-server")) return
  const testIndex = argv.indexOf("test")
  const args = testIndex === -1 ? argv.slice(2) : argv.slice(testIndex + 1)
  const projects: Array<string> = []
  let hasNoDeps = false
  let hasFilter = false
  const takesValue = (i: number) => i < args.length && !(args[i] ?? "-").startsWith("-")

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? ""
    const [flag = "", inline] = arg.startsWith("--") ? arg.split(/=(.*)/s, 2) : [arg]
    if (flag === "--project") {
      if (inline !== undefined) projects.push(inline)
      else while (takesValue(i + 1)) projects.push(args[++i] ?? "")
    } else if (flag === "--no-deps") {
      hasNoDeps = true
    } else if (FILTER_VALUE_FLAGS.has(flag)) {
      hasFilter = true
      if (inline === undefined) i++
    } else if (SELECTING_FLAGS.has(flag)) {
      hasFilter = true
      if (flag === "--only-changed" && inline === undefined && takesValue(i + 1)) i++
    } else if (VALUE_FLAGS.has(flag)) {
      if (inline === undefined) i++
    } else if (OPTIONAL_VALUE_FLAGS.has(flag)) {
      if (inline === undefined && takesValue(i + 1)) i++
    } else if (!arg.startsWith("-")) {
      hasFilter = true
    }
  }

  const [project, ...otherProjects] = projects
  const projectScoped = otherProjects.length === 0 && (project === "parallel" || (project === "desktop" && hasNoDeps))
  if (!projectScoped || !hasFilter) {
    throw new Error(
      "Refusing to run the full e2e suite locally. Run a targeted feature with `pnpm exec playwright test -c e2e/playwright.config.ts --project=parallel <feature>` (or `--project=desktop --no-deps <feature>`), or set `HINACODE_ALLOW_FULL_E2E=1`.",
    )
  }
}

export const configureE2eDisplay = (env: NodeJS.ProcessEnv, platform: NodeJS.Platform, hasX99: boolean) => {
  if (platform === "darwin") return
  if (env.CI || env.HINACODE_E2E_HOST_DISPLAY === "1") {
    if (env.DISPLAY) return
    if (hasX99) {
      env.DISPLAY = ":99"
      return
    }
    throw new Error("No DISPLAY for Electron. Run under `xvfb-run -a pnpm test:e2e` or start `Xvfb :99`.")
  }
  if (!hasX99) {
    throw new Error(
      "Refusing to open Electron on the host display outside CI. Start `Xvfb :99` first, or set `HINACODE_E2E_HOST_DISPLAY=1`.",
    )
  }
  delete env.WAYLAND_DISPLAY
  env.XDG_SESSION_TYPE = "x11"
  env.ELECTRON_OZONE_PLATFORM_HINT = "x11"
  env.DISPLAY = ":99"
}

export default function globalSetup() {
  process.env.GIT_CONFIG_GLOBAL = "/dev/null"
  assertTargetedLocalE2e(process.argv, process.env)
  configureE2eDisplay(process.env, process.platform, existsSync("/tmp/.X11-unix/X99"))
  ensureFreshBuild()
}
