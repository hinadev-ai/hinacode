import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../index.css"
import { RpcError } from "../lib/rpc.ts"
import { ErrorNotice } from "./ErrorNotice.tsx"
import { Button } from "./ui/button.tsx"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx"
import { FieldError } from "./ui/field.tsx"

const UNBROKEN = `sha256_${"9f86d081884c7d659a2feaa0c55ad015".repeat(10)}`
const MULTILINE = Array.from({ length: 80 }, (_, index) => `line-${index}: ${UNBROKEN}`).join("\n")

test("FieldError inside DialogContent wraps unbroken tokens and caps height so footer buttons stay in bounds", async () => {
  await render(
    <Dialog open>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Clone</DialogTitle>
        </DialogHeader>
        <FieldError className="whitespace-pre-wrap">{MULTILINE}</FieldError>
        <DialogFooter>
          <Button>Submit</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>,
  )

  const dialog = page.getByRole("dialog").element() as HTMLElement
  const alert = page.getByRole("alert").element() as HTMLElement
  const submit = page.getByRole("button", { name: "Submit" }).element() as HTMLElement

  expect(dialog.scrollWidth).toBeLessThanOrEqual(dialog.clientWidth)
  expect(alert.getBoundingClientRect().height).toBeLessThanOrEqual(162)
  expect(alert.scrollHeight).toBeGreaterThan(alert.clientHeight)
  expect(submit.getBoundingClientRect().right).toBeLessThanOrEqual(dialog.getBoundingClientRect().right)
})

test("ErrorNotice caps expanded command output without horizontal overflow", async () => {
  const cause = new RpcError({
    tag: "CommandError",
    message: `git clone failed: ${MULTILINE}`,
  })
  const screen = await render(
    <div className="w-80">
      <ErrorNotice cause={cause} describe={(message) => message} />
    </div>,
  )

  await page.getByRole("button", { name: "Details" }).click()
  const pre = screen.container.querySelector("pre")!

  expect(pre.getBoundingClientRect().height).toBeLessThanOrEqual(194)
  expect(pre.scrollHeight).toBeGreaterThan(pre.clientHeight)
  expect(pre.scrollWidth).toBeLessThanOrEqual(pre.clientWidth)
})
