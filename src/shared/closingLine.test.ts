import { expect, test } from "vitest"
import { closingLine } from "./closingLine.ts"

const of = (...texts: ReadonlyArray<string>) => closingLine(texts.map((text) => ({ type: "text", text })))

test("takes the last line of the last text, without its markup", () => {
  expect(
    of("Draft.", "The script is ready.\n\n**Reply OK** and I will start the [narration](https://example.com)."),
  ).toBe("Reply OK and I will start the narration.")
  expect(of("Next:\n\n- [ ] Pick a voice")).toBe("Pick a voice")
})

test("passes over code, tables and rules at the end", () => {
  expect(of("Run this:\n\n```sh\npnpm dev\n```")).toBe("Run this:")
  expect(of("Before\n\n```\n```\n\nShall I merge it?")).toBe("Shall I merge it?")
  expect(of("1. Run this:\n\n    ```sh\n    pnpm dev\n    ```")).toBe("Run this:")
  expect(of("- ```sh\n  pnpm dev\n  ```\n\nShall I merge it?")).toBe("Shall I merge it?")
  expect(of("Run this:\n\n- [ ] ```sh\n  pnpm dev\n  ```")).toBe("Run this:")
  expect(of("It said:\n\n> ```sh\n> pnpm dev\n> ```")).toBe("It said:")
  expect(of("It said:\n\n>```sh\n>pnpm dev\n>```")).toBe("It said:")
  expect(of("```pnpm dev``` starts it.")).toBe("pnpm dev starts it.")
  expect(of("Results\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n---")).toBe("Results")
})

test("has nothing to say without words", () => {
  expect(of("```\nonly code\n```")).toBeNull()
  expect(closingLine([])).toBeNull()
})

test("shortens a long line", () => {
  expect([...(of("字".repeat(500)) ?? "")].length).toBeLessThanOrEqual(201)
})
