import { readdir, realpath, stat } from "node:fs/promises"
import { basename, join } from "node:path"
import { Effect } from "effect"
import { readTree, type TarEntry } from "../tinyVm/tar.ts"

export const SKILL_ROOTS = [".claude/skills", ".codex/skills", ".agents/skills"] as const

const MAX_SKILLS_BYTES = 64 * 1024 * 1024

const skillFolder = (path: string) =>
  Effect.promise(async () => {
    try {
      const folder = await realpath(path)
      return (await stat(join(folder, "SKILL.md"))).isFile() ? folder : undefined
    } catch {
      return undefined
    }
  })

export const skillEntries = (home: string) =>
  Effect.gen(function* () {
    const entries: Array<TarEntry> = []
    let usedBytes = 0
    for (const root of SKILL_ROOTS) {
      const names = yield* Effect.promise(() => readdir(join(home, root)).catch(() => []))
      for (const name of names.toSorted()) {
        const folder = yield* skillFolder(join(home, root, name))
        if (folder === undefined) continue
        const tree = yield* readTree(folder, MAX_SKILLS_BYTES, usedBytes)
        const prefix = basename(folder)
        for (const entry of tree) {
          if (entry.type === "file") usedBytes += entry.data.length
          entries.push({ ...entry, path: `${root}/${name}${entry.path.slice(prefix.length)}` })
        }
      }
    }
    return entries
  })
