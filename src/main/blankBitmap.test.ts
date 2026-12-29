import { describe, expect, test } from "vitest"
import { isBlankBitmap } from "./blankBitmap.ts"

const bitmap = (drawn: number) => {
  const pixels = Buffer.alloc(200 * 100 * 4, 255)
  pixels.fill(0, 4000, 4000 + drawn * 4)
  return pixels
}

describe("isBlankBitmap", () => {
  test("calls a single colour, an empty capture and stray pixels blank", () => {
    expect(isBlankBitmap(bitmap(0))).toBe(true)
    expect(isBlankBitmap(Buffer.alloc(0))).toBe(true)
    expect(isBlankBitmap(bitmap(20))).toBe(true)
  })

  test("keeps a page with a line of text", () => {
    expect(isBlankBitmap(bitmap(400))).toBe(false)
  })
})
