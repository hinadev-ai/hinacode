import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../../index.css"
import { Kbd } from "./kbd.tsx"

test("a key cap keeps an edge on a muted surface, so a lone period still reads as a key", async () => {
  await render(
    <div data-testid="surface" className="bg-muted p-2">
      <Kbd>.</Kbd>
    </div>,
  )
  const surface = getComputedStyle(page.getByTestId("surface").element())
  const cap = getComputedStyle(page.getByText(".").element())

  const sameFill = cap.backgroundColor === surface.backgroundColor
  expect(sameFill && cap.boxShadow === "none").toBe(false)
})
