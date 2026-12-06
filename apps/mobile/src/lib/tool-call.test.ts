import { TOOL_OUTPUT_PREVIEW_CHARS } from "@shared/compactTranscript.ts"
import { describe, expect, it } from "vitest"
import { copy } from "./copy"
import { shownOutput } from "./tool-call"

describe("shownOutput", () => {
  it("strips color codes and trailing whitespace from command output", () => {
    expect(shownOutput("\x1b[32mok\x1b[0m 3 tests\n\n")).toEqual({ text: "ok 3 tests", truncated: false })
  })

  it("reads the text blocks of an MCP result and names its images", () => {
    const output = { content: [{ type: "text", text: "saved" }, { type: "image", data: "…" }] }
    expect(shownOutput(output).text).toBe(`saved\n${copy("mobile_chat_tool_output_image")}`)
  })

  it("prints any other value as JSON and nothing as empty", () => {
    expect(shownOutput({ ok: true }).text).toBe('{\n  "ok": true\n}')
    expect(shownOutput(undefined).text).toBe("")
    expect(shownOutput(null).text).toBe("")
  })

  it("keeps only the end of a long output, from the start of a line", () => {
    const lines = Array.from({ length: 2000 }, (_, index) => `line ${index}`)
    const { text, truncated } = shownOutput(lines.join("\n"))
    expect(truncated).toBe(true)
    expect(text.length).toBeLessThanOrEqual(TOOL_OUTPUT_PREVIEW_CHARS)
    expect(text.startsWith("line ")).toBe(true)
    expect(text.endsWith("line 1999")).toBe(true)
  })
})
