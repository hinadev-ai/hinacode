import { describe, expect, test } from "@effect/vitest"
import { ansiSegments } from "./ansi.ts"

describe("ansiSegments", () => {
  test("keeps plain text as one unstyled run", () => {
    expect(ansiSegments("hello\nworld")).toEqual([{ text: "hello\nworld", style: {} }])
  })

  test("maps named colors to the terminal palette and keeps text styles", () => {
    expect(ansiSegments("\x1b[1mUsage:\x1b[0m skills \x1b[31merr\x1b[0m \x1b[92mok\x1b[39m")).toEqual([
      { text: "Usage:", style: { fontWeight: "bold" } },
      { text: " skills ", style: {} },
      { text: "err", style: { color: "var(--term-color-1)" } },
      { text: " ", style: {} },
      { text: "ok", style: { color: "var(--term-color-10)" } },
    ])
  })

  test("dims faint text with the muted color instead of opacity", () => {
    expect(ansiSegments("\x1b[2mat retry.ts:128\x1b[22m")).toEqual([
      { text: "at retry.ts:128", style: { color: "var(--muted-foreground)" } },
    ])
  })

  test("picks a readable color for labels and the text color for plain black", () => {
    expect(ansiSegments("\x1b[30mplain\x1b[0m\x1b[30;42mPASS\x1b[0m")).toEqual([
      { text: "plain", style: {} },
      { text: "PASS", style: { color: "contrast-color(var(--term-color-2))", backgroundColor: "var(--term-color-2)" } },
    ])
  })

  test("keeps the color of block and powerline glyphs in a label", () => {
    const backgroundColor = "var(--term-color-0)"
    expect(ansiSegments("\x1b[31;40m▀▀ hot\x1b[0m\x1b[38;2;255;0;255;40m\ue0b0\x1b[0m")).toEqual([
      { text: "▀▀", style: { color: "var(--term-color-1)", backgroundColor } },
      { text: " hot", style: { color: "contrast-color(var(--term-color-0))", backgroundColor } },
      { text: "\ue0b0", style: { color: "rgb(255, 0, 255)", backgroundColor } },
    ])
  })

  test("passes truecolor through", () => {
    expect(ansiSegments("\x1b[38;2;10;20;30mx")).toEqual([{ text: "x", style: { color: "rgb(10, 20, 30)" } }])
  })

  test("forgets truecolor after a reset", () => {
    expect(ansiSegments("\x1b[38;2;1;2;3;48;2;40;40;40mRGB\x1b[0m\x1b[31mred\x1b[30;42mPASS")).toEqual([
      { text: "RGB", style: { color: "rgb(1, 2, 3)", backgroundColor: "rgb(40, 40, 40)" } },
      { text: "red", style: { color: "var(--term-color-1)" } },
      { text: "PASS", style: { color: "contrast-color(var(--term-color-2))", backgroundColor: "var(--term-color-2)" } },
    ])
  })

  test("drops cursor and screen control codes", () => {
    const text = ansiSegments("\x1b[?25l│\n\x1b[1G\x1b[J◇ done\x1b[?25h")
    expect(text.map((segment) => segment.text).join("")).toBe("│\n◇ done")
  })
})
