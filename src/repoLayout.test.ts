import { existsSync, globSync, readdirSync, readlinkSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"

const root = join(import.meta.dirname, "..")
const entries = (path: string) => (existsSync(join(root, path)) ? readdirSync(join(root, path)) : [])

test("every skill in .agents/skills is linked from .claude/skills, so Codex and Claude Code both load it", () => {
  const links = Object.fromEntries(
    entries(".claude/skills").map((name) => [name, readlinkSync(join(root, ".claude/skills", name))]),
  )
  expect(links).toEqual(
    Object.fromEntries(entries(".agents/skills").map((skill) => [skill, `../../.agents/skills/${skill}`])),
  )
})

test("a .tsx test is a *.component.test.tsx, the only kind vitest runs", () => {
  const skipped = globSync("src/**/*.test.tsx", { cwd: root }).filter((path) => !path.endsWith(".component.test.tsx"))
  expect(skipped).toEqual([])
})
