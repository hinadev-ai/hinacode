import { expect, it } from "vitest"
import { logTail } from "./log-tail"

it("keeps the last lines and drops trailing blank ones", () => {
  expect(logTail("a\nb\nc\nd\n\n", 2, 100)).toBe("c\nd")
})

it("keeps only the last redraw of a progress line", () => {
  expect(logTail("installing 10%\rinstalling 50%\rinstalling 100%\r\ndone", 5, 100)).toBe("installing 100%\ndone")
})

it("caps a long unbroken line to the last characters", () => {
  expect(logTail(`start\n${"x".repeat(50)}end`, 5, 10)).toBe("xxxxxxxend")
})

it("strips terminal colors before picking the last redraw", () => {
  expect(logTail("\x1b[31mfatal: package missing\x1b[0m\r\x1b[0m\nexit 1", 5, 100)).toBe(
    "fatal: package missing\nexit 1",
  )
})
