import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { BrowserCommand, BrowserUrl } from "./browser.ts"

describe("remote browser boundary", () => {
  test.each(["http://localhost:5173/", "https://example.com/path", "http://[::1]:3000/"])(
    "accepts a web address %s",
    (url) => expect(Schema.decodeUnknownSync(BrowserUrl)(url)).toBe(url),
  )

  test.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,hello",
    "chrome://settings",
    "localhost:5173",
  ])("refuses a non-web navigation %s", (url) => {
    expect(Schema.is(BrowserUrl)(url)).toBe(false)
    expect(Schema.is(BrowserCommand)({ kind: "navigate", url })).toBe(false)
  })

  test("refuses arbitrary protocol calls and script evaluation", () => {
    expect(Schema.is(BrowserCommand)({ kind: "Runtime.evaluate", expression: "process.exit()" })).toBe(false)
    expect(Schema.is(BrowserCommand)({ kind: "evaluate", script: "document.cookie" })).toBe(false)
  })
})
