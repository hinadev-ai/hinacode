import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, expect, test } from "vitest"
import { diskResponse } from "./diskResponse.ts"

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
