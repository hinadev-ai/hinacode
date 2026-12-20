import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { describe, expect, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import {
  mergeRepoActions,
  readRepoConfig,
  readRepoConfigWithFallback,
  REPO_CONFIG_FILE,
  resolveSettleScript,
  resolveSetupScript,
} from "./projectConfig.ts"

const makeDir = () => mkdtempSync(join(tmpdir(), "hinacode-repo-config-"))

describe("projectConfig", () => {
  it.live("reads valid hinacode.json and trims empty scripts and blank actions", () =>
    Effect.gen(function* () {
      const dir = makeDir()
      writeFileSync(
        join(dir, REPO_CONFIG_FILE),
        JSON.stringify({
          setupScript: "  pnpm install  ",
          settleScript: "rm -rf .next",
          actions: [
            { name: "Dev", command: "pnpm dev" },
            { name: "  ", command: "ignored" },
            { name: "Test", command: "pnpm test" },
          ],
        }),
      )

      const fs = yield* FileSystem.FileSystem
      const config = yield* readRepoConfig(fs, dir)

      expect(config).toStrictEqual({
        setupScript: "pnpm install",
        settleScript: "rm -rf .next",
        actions: [
          { name: "Dev", command: "pnpm dev" },
          { name: "Test", command: "pnpm test" },
        ],
      })
      expect(resolveSetupScript({ setupScript: null }, config)).toBe("pnpm install")
      expect(resolveSetupScript({ setupScript: "custom setup" }, config)).toBe("custom setup")
      expect(resolveSettleScript(config)).toBe("rm -rf .next")
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live("returns null when hinacode.json is absent or malformed", () =>
    Effect.gen(function* () {
      const empty = makeDir()
      const broken = makeDir()
      writeFileSync(join(broken, REPO_CONFIG_FILE), "{ not valid json")

      const fs = yield* FileSystem.FileSystem
      expect(yield* readRepoConfig(fs, empty)).toBeNull()
      expect(yield* readRepoConfig(fs, broken)).toBeNull()
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live("falls back to root directory when worktree has no hinacode.json", () =>
    Effect.gen(function* () {
      const root = makeDir()
      const worktree = makeDir()
      writeFileSync(join(root, REPO_CONFIG_FILE), JSON.stringify({ setupScript: "from root" }))

      const fs = yield* FileSystem.FileSystem
      const config = yield* readRepoConfigWithFallback(fs, worktree, root)

      expect(config).toStrictEqual({ setupScript: "from root" })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it("merges repo actions while letting local project actions override by name", () => {
    const merged = mergeRepoActions(
      [{ name: "Dev", command: "pnpm dev --port 4000" }],
      [
        { name: "dev", command: "pnpm dev" },
        { name: "Test", command: "pnpm test" },
      ],
    )
    expect(merged).toStrictEqual([
      { name: "Dev", command: "pnpm dev --port 4000" },
      { name: "Test", command: "pnpm test" },
    ])
  })
})
