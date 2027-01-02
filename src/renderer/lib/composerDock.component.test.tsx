import { expect, test } from "vitest"
import { render } from "vitest-browser-react"
import { passesWheel } from "./composerDock.ts"

const passes = async (overscroll: "auto" | "contain", scrollTop: number, lines: number, deltaY: number) => {
  const { container } = await render(
    <div data-dock>
      <div data-box style={{ height: 50, overflowY: "auto", overscrollBehavior: overscroll }}>
        <div data-line style={{ height: lines * 20 }} />
      </div>
    </div>,
  )
  container.querySelector("[data-box]")!.scrollTop = scrollTop
  const dock = container.querySelector("[data-dock]")!
  let result: boolean | null = null
  dock.addEventListener("wheel", (event) => (result = passesWheel(event as WheelEvent, dock)))
  container.querySelector("[data-line]")!.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }))
  return result
}

test.each([
  ["a box with room to scroll keeps the wheel", "auto", 40, 10, -100, false],
  ["a box at its top passes the wheel on", "auto", 0, 10, -100, true],
  ["a box at its top that contains overscroll keeps the wheel", "contain", 0, 10, -100, false],
  ["a box that contains overscroll but has no room passes the wheel on", "contain", 0, 1, -100, true],
] as const)("%s", async (_, overscroll, scrollTop, lines, deltaY, expected) => {
  expect(await passes(overscroll, scrollTop, lines, deltaY)).toBe(expected)
})
