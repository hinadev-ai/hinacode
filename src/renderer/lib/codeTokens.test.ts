import { describe, expect, test, vi } from "vitest"
import { codeRuns, type Loaded } from "./codeTokens.ts"

describe("codeRuns", () => {
  test("caches tokenization results and evicts least-recently-used entries past the bound", () => {
    const codeToTokens = vi.fn((code: string) => ({
      tokens: [[{ content: code, color: "#fff" }]],
    }))
    const loaded: Loaded = {
      highlighter: { codeToTokens } as unknown as Loaded["highlighter"],
      theme: "lru-test-theme",
    }

    const first = codeRuns(loaded, "const a = 1", "ts")
    const second = codeRuns(loaded, "const a = 1", "ts")
    expect(second).toBe(first)
    expect(codeToTokens).toHaveBeenCalledTimes(1)

    for (let index = 0; index < 64; index++) {
      codeRuns(loaded, `const v${index} = ${index}`, "ts")
    }
    expect(codeToTokens).toHaveBeenCalledTimes(65)

    codeRuns(loaded, "const a = 1", "ts")
    expect(codeToTokens).toHaveBeenCalledTimes(66)
  })
})
