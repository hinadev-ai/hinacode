import { describe, expect, it } from "vitest"
import { nextRevealedLength, snapToGraphemeBoundary } from "./textReveal.ts"

describe("textReveal", () => {
  it("drains backlog proportionally over the reveal horizon", () => {
    const text = "a".repeat(300)
    const first = nextRevealedLength(text, 0, 15)
    expect(first).toBe(30)
    const afterFullHorizon = nextRevealedLength(text, 0, 150)
    expect(afterFullHorizon).toBe(300)
  })

  it("advances at least one grapheme even for tiny elapsed time", () => {
    expect(nextRevealedLength("hello", 0, 1)).toBe(1)
    expect(nextRevealedLength("hello", 5, 16)).toBe(5)
  })

  it("never splits surrogate pairs or ZWJ emoji clusters", () => {
    const family = "👨‍👩‍👧‍👦"
    const text = `hi ${family} ok`
    const snapped = snapToGraphemeBoundary(text, 5, 3)
    expect(snapped).toBe(3 + family.length)
  })
})
