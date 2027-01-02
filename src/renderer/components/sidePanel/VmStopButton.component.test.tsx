import { act } from "react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import "../../index.css"
import { VmStopButton } from "./VmStopButton.tsx"

const renderButton = async () => {
  const stop = vi.fn<() => void>()
  await render(
    <>
      <VmStopButton disabled={false} onStop={stop} />
      <button type="button">Elsewhere</button>
    </>,
  )
  return stop
}

const pause = (ms: number) => act(() => vi.advanceTimersByTime(ms))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
})

afterEach(() => {
  vi.useRealTimers()
})

const idle = page.getByRole("button", { name: "Stop VM", exact: true })
const armed = page.getByRole("button", { name: "Click again to stop", exact: true })

test("two separate clicks stop the VM", async () => {
  const stop = await renderButton()
  await idle.click()
  await expect.element(armed).toBeVisible()
  await expect.element(page.getByRole("status").filter({ hasText: "Click again to stop" })).toBeInTheDocument()
  await pause(600)
  await armed.click()
  await expect.poll(() => stop.mock.calls.length).toBe(1)
})

test("a double-click or a burst of clicks only arms the button", async () => {
  const stop = await renderButton()
  await idle.dblClick()
  await expect.element(armed).toBeVisible()
  await armed.tripleClick()
  expect(stop).not.toHaveBeenCalled()
})

test("the armed button resets on its own after three seconds", async () => {
  const stop = await renderButton()
  await idle.click()
  await expect.element(armed).toBeVisible()
  await pause(2999)
  await expect.element(armed).toBeVisible()
  await pause(1)
  await expect.element(idle).toBeVisible()
  expect(stop).not.toHaveBeenCalled()
})

test("a second click within half a second is ignored", async () => {
  const stop = await renderButton()
  await idle.click()
  await expect.element(armed).toBeVisible()
  await pause(499)
  await armed.click()
  expect(stop).not.toHaveBeenCalled()
  await expect.element(armed).toBeVisible()
  await pause(1)
  await armed.click()
  expect(stop).toHaveBeenCalledTimes(1)
})

test("steady clicks 400 ms apart stop the VM once, even when the system counts them as one multi-click", async () => {
  const stop = await renderButton()
  await expect.element(idle).toBeVisible()
  const button = idle.element()
  const click = (detail: number) =>
    act(() => button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail })))
  await click(1)
  await expect.element(armed).toBeVisible()
  await pause(400)
  await click(2)
  expect(stop).not.toHaveBeenCalled()
  await pause(400)
  await click(3)
  expect(stop).toHaveBeenCalledTimes(1)
  await expect.element(idle).toBeVisible()
})

test("Escape and leaving the button reset it", async () => {
  const escaped = vi.fn<() => void>()
  document.addEventListener("keydown", escaped)
  const stop = await renderButton()
  await idle.click()
  await userEvent.keyboard("{Escape}")
  await expect.element(idle).toBeVisible()
  expect(escaped).not.toHaveBeenCalled()
  document.removeEventListener("keydown", escaped)
  await idle.click()
  await expect.element(armed).toBeVisible()
  await page.getByRole("button", { name: "Elsewhere" }).click()
  await expect.element(idle).toBeVisible()
  expect(stop).not.toHaveBeenCalled()
})

test.each(["Enter", " "])("the %j key arms and confirms, and holding it presses once", async (key) => {
  const stop = await renderButton()
  const clicked = vi.fn<() => void>()
  idle.element().addEventListener("click", clicked)
  ;(idle.element() as HTMLElement).focus()
  await userEvent.keyboard(`{${key}>30/}`)
  await expect.element(armed).toBeVisible()
  expect(clicked).toHaveBeenCalledTimes(1)
  await pause(600)
  await userEvent.keyboard(`{${key}}`)
  await expect.poll(() => stop.mock.calls.length).toBe(1)
})
