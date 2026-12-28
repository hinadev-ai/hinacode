import { describe, expect, it } from "vitest"
import { type ComposerFocusEvent, composerFocus, restingFocus } from "./composer-focus"

const after = (...events: ComposerFocusEvent[]) => events.reduce(composerFocus, restingFocus)

describe("composerFocus", () => {
  it("opens with the keyboard, whichever of focus and keyboard comes first", () => {
    expect(after("focus").open).toBe(false)
    expect(after("focus", "keyboardShown").open).toBe(true)
    expect(after("keyboardShown").open).toBe(false)
    expect(after("keyboardShown", "focus").open).toBe(true)
  })

  it("opens without a keyboard once the wait is over", () => {
    expect(after("focus", "settled").open).toBe(true)
    expect(after("focus", "blur", "settled").open).toBe(false)
  })

  it("closes with the keyboard, even while the input keeps focus", () => {
    expect(after("focus", "keyboardShown", "keyboardHidden").open).toBe(false)
    expect(after("focus", "keyboardShown", "keyboardHidden", "keyboardShown").open).toBe(true)
  })

  it("closes on blur when there is no keyboard to hide", () => {
    expect(after("focus", "settled", "blur").open).toBe(false)
  })

  it("stays open under a sheet that takes the keyboard or the focus", () => {
    expect(after("focus", "keyboardShown", "covered", "keyboardHidden").open).toBe(true)
    expect(after("focus", "keyboardShown", "covered", "keyboardHidden", "blur").open).toBe(true)
  })

  it("stays open when the sheet closes and focus comes back", () => {
    const covered: ComposerFocusEvent[] = ["focus", "keyboardShown", "covered", "keyboardHidden", "blur"]
    expect(after(...covered, "uncovered").open).toBe(true)
    expect(after(...covered, "uncovered", "focus", "keyboardShown", "settled").open).toBe(true)
  })

  it("closes when the sheet closes and focus does not come back", () => {
    expect(after("focus", "keyboardShown", "covered", "blur", "uncovered", "settled").open).toBe(false)
  })

  it("reopens before focus arrives, and closes if it never does", () => {
    expect(after("reopen").open).toBe(true)
    expect(after("reopen", "focus", "settled").open).toBe(true)
    expect(after("reopen", "settled").open).toBe(false)
  })

  it("does not move until it is first used", () => {
    expect(after("keyboardShown", "covered", "uncovered").used).toBe(false)
    expect(after("focus", "blur").used).toBe(true)
  })

  it("stays closed under a sheet opened from the closed composer", () => {
    expect(after("covered", "uncovered", "settled").open).toBe(false)
  })
})
