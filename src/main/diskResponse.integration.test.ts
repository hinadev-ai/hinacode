import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, expect, test, vi } from "vitest"
import { diskResponse } from "./diskResponse.ts"

const race = vi.hoisted(() => ({ before: () => {}, after: () => {} }))
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>()
  return {
    ...real,
    realpath: async (path: string) => {
      race.before()
      const found = await real.realpath(path)
      race.after()
      return found
    },
  }
})

let dir = ""
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "kk-disk-response-"))
  writeFileSync(join(dir, "clip.mp4"), "0123456789")
  writeFileSync(join(dir, "empty.mp4"), "")
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ask = (name: string, range?: string) =>
  diskResponse(
    new Request("https://media.test/", range === undefined ? {} : { headers: { range } }),
    join(dir, name),
    "video/mp4",
  )

test.each([
  [undefined, 200, null, "0123456789"],
  ["bytes=0-", 206, "bytes 0-9/10", "0123456789"],
  ["bytes=4-6", 206, "bytes 4-6/10", "456"],
  ["bytes=-2", 206, "bytes 8-9/10", "89"],
  ["bytes=20-", 416, "bytes */10", ""],
])("answers the range %s with %i", async (range, status, contentRange, body) => {
  const response = await ask("clip.mp4", range)
  expect([response.status, response.headers.get("content-range"), await response.text()]).toEqual([
    status,
    contentRange,
    body,
  ])
})

test("answers an empty and a missing file", async () => {
  expect((await ask("empty.mp4")).status).toBe(200)
  expect((await ask("gone.mp4")).status).toBe(404)
})

test("refuses a file or folder that became a link after it was checked", async () => {
  mkdirSync(join(dir, "own"))
  mkdirSync(join(dir, "other"))
  writeFileSync(join(dir, "other/take.mp4"), "secret")
  symlinkSync(join(dir, "other/take.mp4"), join(dir, "own/take.mp4"))
  expect((await ask("own/take.mp4")).status).toBe(404)
  renameSync(join(dir, "own"), join(dir, "own-before"))
  symlinkSync(join(dir, "other"), join(dir, "own"))
  expect((await ask("own/take.mp4")).status).toBe(404)
})

test("keeps serving the file it opened when the path changes under it", async () => {
  writeFileSync(join(dir, "swap.mp4"), "0123456789")
  const response = await ask("swap.mp4", "bytes=2-5")
  rmSync(join(dir, "swap.mp4"))
  symlinkSync(join(dir, "clip.mp4"), join(dir, "swap.mp4"))
  expect(await response.text()).toBe("2345")
})

test.runIf(process.platform === "linux")(
  "refuses a file opened through a folder that was swapped only briefly",
  async () => {
    mkdirSync(join(dir, "mine"))
    mkdirSync(join(dir, "theirs"))
    writeFileSync(join(dir, "mine/take.mp4"), "mine")
    writeFileSync(join(dir, "theirs/take.mp4"), "secret")
    const swapIn = () => {
      renameSync(join(dir, "mine"), join(dir, "mine-aside"))
      symlinkSync(join(dir, "theirs"), join(dir, "mine"))
    }
    const swapOut = () => {
      rmSync(join(dir, "mine"))
      renameSync(join(dir, "mine-aside"), join(dir, "mine"))
    }
    swapIn()
    Object.assign(race, { before: swapOut, after: swapIn })
    const response = await ask("mine/take.mp4")
    Object.assign(race, { before: () => {}, after: () => {} })
    expect([response.status, await response.text()]).toEqual([404, ""])
  },
)
