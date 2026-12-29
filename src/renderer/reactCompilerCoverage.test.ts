import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { transformSync } from "@babel/core"
import { describe, expect, test } from "vitest"

const rendererRoot = dirname(fileURLToPath(import.meta.url))

const collectSourceFiles = (dir: string): Array<string> => {
  const files: Array<string> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === "paraglide") continue
      files.push(...collectSourceFiles(full))
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx)$/.test(entry.name) &&
      !entry.name.endsWith(".d.ts")
    ) {
      files.push(full)
    }
  }
  return files
}

const ALLOWED_BAILOUTS: Readonly<Record<string, { readonly count: number; readonly reason: string }>> = {
  "components/ActionDialog.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/BotDialog.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/Composer.tsx": {
    count: 3,
    reason: "try/finally in async submit handlers (React Compiler HIR limitation)",
  },
  "components/DeleteProjectDialog.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/FileExplorer.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/MessageActions.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/PlanUsage.tsx": { count: 1, reason: "try/finally (React Compiler HIR limitation)" },
  "components/ProjectDialog.tsx": { count: 1, reason: "try without catch (React Compiler HIR limitation)" },
  "components/RaceBar.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/TerminalDrawer.tsx": {
    count: 1,
    reason: "non-reorderable CallExpression (React Compiler HIR limitation)",
  },
  "components/bots/BotMenu.tsx": { count: 1, reason: "value block inside try/catch (React Compiler HIR limitation)" },
  "components/bots/ProjectSettingsDialog.tsx": {
    count: 2,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/pullRequest/PullRequestHeader.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/settings/AccountSettings.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/settings/KeybindingSettings.tsx": {
    count: 2,
    reason: "computed property in ObjectPattern (React Compiler HIR limitation)",
  },
  "components/settings/MagpieConnectionField.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/settings/ModelSettings.tsx": {
    count: 2,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/settings/SakanaConnectionField.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/settings/WorktreeRootField.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/sidePanel/BoatVmScreen.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/sidePanel/BotConnections.tsx": {
    count: 2,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/sidePanel/BotFileSection.tsx": {
    count: 1,
    reason: "value block inside try/catch (React Compiler HIR limitation)",
  },
  "components/sidePanel/TinyVmView.tsx": { count: 1, reason: "try without catch (React Compiler HIR limitation)" },
  "components/sidePanel/ViewStatus.tsx": {
    count: 2,
    reason: "dynamic hook helper parameter",
  },
  "components/sidePanel/devices/DeviceAccessibilityOverlay.tsx": {
    count: 1,
    reason: "try/finally (React Compiler HIR limitation)",
  },
  "components/sidePanel/devices/DeviceAnnotator.tsx": {
    count: 1,
    reason: "try/finally (React Compiler HIR limitation)",
  },
  "components/sidePanel/devices/DeviceLogsDrawer.tsx": {
    count: 2,
    reason: "try/finally (React Compiler HIR limitation)",
  },
  "components/sidePanel/devices/DeviceReady.tsx": {
    count: 2,
    reason: "try/finally without catch (React Compiler HIR limitation)",
  },
  "components/sidePanel/devices/DeviceToolsDrawer.tsx": {
    count: 1,
    reason: "try/finally (React Compiler HIR limitation)",
  },
}

type CompilerEvent = {
  readonly kind: string
  readonly detail?: { readonly reason?: string; readonly description?: string }
  readonly fnLoc?: { readonly start?: { readonly line?: number } }
}

describe("React Compiler coverage", () => {
  test("compiles renderer components and hooks without unexpected bailouts", () => {
    const files = collectSourceFiles(rendererRoot)
    expect(files.length).toBeGreaterThan(50)

    const failures: Array<string> = []
    const seenAllowed = new Set<string>()
    let compiledCount = 0

    for (const file of files) {
      const rel = relative(rendererRoot, file).replaceAll("\\", "/")
      const source = readFileSync(file, "utf8")
      const fileErrors: Array<string> = []

      transformSync(source, {
        filename: file,
        babelrc: false,
        configFile: false,
        presets: [["@babel/preset-typescript", { isTSX: file.endsWith(".tsx"), allExtensions: true }]],
        plugins: [
          [
            "babel-plugin-react-compiler",
            {
              logger: {
                logEvent(_filename: string | null, event: CompilerEvent) {
                  if (event.kind === "CompileSuccess") {
                    compiledCount++
                  } else if (event.kind === "CompileError" || event.kind === "PipelineError") {
                    const line = event.fnLoc?.start?.line ?? 0
                    const reason = event.detail?.reason ?? event.detail?.description ?? event.kind
                    fileErrors.push(`${rel}:${line} ${reason}`)
                  }
                },
              },
            },
          ],
        ],
      })

      const allowed = ALLOWED_BAILOUTS[rel]
      if (fileErrors.length > 0) {
        if (allowed !== undefined && fileErrors.length <= allowed.count) {
          seenAllowed.add(rel)
        } else {
          failures.push(...fileErrors)
        }
      }
    }

    const staleAllowlist = Object.keys(ALLOWED_BAILOUTS).filter((rel) => !seenAllowed.has(rel))
    expect(compiledCount).toBeGreaterThan(100)
    expect(failures).toStrictEqual([])
    expect(staleAllowlist).toStrictEqual([])
  }, 60_000)
})
