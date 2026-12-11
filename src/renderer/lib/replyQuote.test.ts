import { describe, expect, test } from "@effect/vitest"
import { formatReplyQuote, placeSelectionToolbar, promptWithQuotes, type ReplySelection } from "./replyQuote.ts"

const makeSelection = (overrides: Partial<ReplySelection> = {}): ReplySelection => ({
  text: "quoted text",
  rect: { top: 200, bottom: 220, left: 100, right: 260 },
  sourceLeft: 80,
  viewportRect: { top: 0, bottom: 600, left: 0, right: 800 },
  ...overrides,
})

describe("formatReplyQuote", () => {
  test("prefixes single and multiple lines with blockquote markers", () => {
    expect(formatReplyQuote("hello world")).toBe("> hello world")
    expect(formatReplyQuote("first\nsecond")).toBe("> first\n> second")
  })

  test("normalizes line endings and strips leading and trailing blank lines", () => {
    expect(formatReplyQuote("\r\n\r\nhello\r\nworld\r\n\r\n")).toBe("> hello\n> world")
    expect(formatReplyQuote("\r  \rfirst\rsecond\r\r")).toBe("> first\n> second")
  })

  test("collapses three or more newlines into a single quoted blank line", () => {
    expect(formatReplyQuote("para one\n\n\n\npara two")).toBe("> para one\n> \n> para two")
    expect(formatReplyQuote("para one\n   \n\t\npara two")).toBe("> para one\n> \n> para two")
  })

  test("preserves internal indentation on code lines", () => {
    expect(formatReplyQuote("if (ok) {\n  return 1\n}")).toBe("> if (ok) {\n>   return 1\n> }")
  })

  test("returns empty string for whitespace-only input", () => {
    expect(formatReplyQuote("")).toBe("")
    expect(formatReplyQuote("   \n\t\r\n  ")).toBe("")
  })
})

describe("promptWithQuotes", () => {
  test("without quotes the prompt is the text", () => {
    expect(promptWithQuotes("hello", [])).toBe("hello")
  })

  test("quotes follow the typed reply as separate blockquotes", () => {
    expect(
      promptWithQuotes("can we simplify these?", [
        { id: "a", text: "first part" },
        { id: "b", text: "line one\nline two" },
      ]),
    ).toBe(
      [
        "can we simplify these?",
        "",
        "Quoted from your earlier replies:",
        "",
        "> first part",
        "",
        "> line one",
        "> line two",
      ].join("\n"),
    )
  })
})

describe("placeSelectionToolbar", () => {
  const toolbar = { width: 80, height: 28 }
  const windowSize = { width: 1000, height: 700 }

  test("pins horizontally to sourceLeft and places 6px above selection when room exists", () => {
    const position = placeSelectionToolbar(makeSelection(), toolbar, windowSize)
    expect(position).toStrictEqual({ left: 80, top: 166, placement: "above" })
  })

  test("clamps horizontal position inside viewport and window margins", () => {
    const nearLeft = placeSelectionToolbar(makeSelection({ sourceLeft: 2 }), toolbar, windowSize)
    expect(nearLeft.left).toBe(8)

    const nearRight = placeSelectionToolbar(makeSelection({ sourceLeft: 760 }), toolbar, windowSize)
    expect(nearRight.left).toBe(712)
  })

  test("flips 6px below selection when near the top of the viewport", () => {
    const position = placeSelectionToolbar(
      makeSelection({ rect: { top: 20, bottom: 40, left: 100, right: 260 } }),
      toolbar,
      windowSize,
    )
    expect(position).toStrictEqual({ left: 80, top: 46, placement: "below" })
  })

  test("clamps vertically inside viewport when selection spans the viewport", () => {
    const position = placeSelectionToolbar(
      makeSelection({ rect: { top: 4, bottom: 596, left: 100, right: 260 } }),
      toolbar,
      windowSize,
    )
    expect(position.top).toBeGreaterThanOrEqual(8)
    expect(position.top + toolbar.height).toBeLessThanOrEqual(592)
  })
})
