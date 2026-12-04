import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const directory = join(import.meta.dirname, "migrations")
const files = readdirSync(directory)
const idOf = (file: string) => Number(file.split("_")[0])

const gitShow = (spec: string) => {
  try {
    return execFileSync("git", ["show", spec], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return null
  }
}

const shippedOnMain = (() => {
  const listing = gitShow("origin/main:src/main/db/migrations/")
  return listing === null ? null : listing.split("\n").filter((line) => /^\d{4}_.+\.ts$/.test(line))
})()

describe("migrations", () => {
  it("are named NNNN_snake_case.ts", () => {
    expect(files.filter((file) => !/^\d{4}_[a-z0-9_]+\.ts$/.test(file))).toEqual([])
  })

  it("are all registered in migrator.ts", () => {
    const migrator = readFileSync(join(import.meta.dirname, "migrator.ts"), "utf8")
    expect(files.filter((file) => !migrator.includes(`"./migrations/${file}"`))).toEqual([])
  })

  it("never reuse an id, and never use id 3, which a removed migration recorded in old databases", () => {
    const ids = files.map(idOf)
    expect(ids).not.toContain(3)
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
  })

  it.skipIf(shippedOnMain === null)("that main has shipped are never edited; add a new migration instead", () => {
    const edited = (shippedOnMain ?? []).filter(
      (file) =>
        files.includes(file) &&
        gitShow(`origin/main:src/main/db/migrations/${file}`) !== readFileSync(join(directory, file), "utf8"),
    )
    expect(edited).toEqual([])
  })
})
