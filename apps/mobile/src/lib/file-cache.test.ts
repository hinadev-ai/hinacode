import { describe, expect, it } from "vitest"
import { evictions, fileText } from "./file-cache"

const entry = (name: string, size: number, savedAt: number) => ({ name, size, savedAt })
const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name)

describe("evictions", () => {
  const files = [entry("newest", 40, 3), entry("oldest", 40, 1), entry("middle", 40, 2)]

  it("keeps everything under the limit", () => {
    expect(evictions(files, 0, 120)).toEqual([])
  })

  it("makes room by deleting the oldest first", () => {
    expect(names(evictions(files, 10, 120))).toEqual(["oldest"])
    expect(names(evictions(files, 41, 120))).toEqual(["oldest", "middle"])
  })

  it("deletes the rest for a file larger than the whole cache", () => {
    expect(names(evictions(files, 500, 120))).toEqual(["oldest", "middle", "newest"])
  })
})

describe("fileText", () => {
  const encode = (text: string) => new TextEncoder().encode(text)

  it("reads UTF-8", () => {
    expect(fileText(encode("報告 ✓"), 10)).toEqual({ content: "報告 ✓", binary: false, truncated: false })
  })

  it("drops a character cut in half at the limit", () => {
    const cut = encode("報告").subarray(0, 4)
    expect(fileText(cut, 6)).toEqual({ content: "報", binary: false, truncated: true })
  })

  it("calls a file with a zero byte binary", () => {
    expect(fileText(new Uint8Array([80, 75, 3, 4, 0]), 5).binary).toBe(true)
  })
})
