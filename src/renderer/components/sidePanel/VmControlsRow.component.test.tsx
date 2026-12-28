import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge, PushEvent } from "../../../shared/contract.ts"
import { defaultSettings, Locale, type Thread, type VmControl } from "../../../shared/domain.ts"
import "../../index.css"
import { loadLocale } from "../../lib/localeCatalogs.ts"
import { threadVmAtom } from "../../lib/rpc.ts"
import { setLocale } from "../../paraglide/runtime.js"
import { useUi } from "../../stores/ui.ts"
import { TooltipProvider } from "../ui/tooltip.tsx"
import FloatingVm from "./FloatingVm.tsx"
import { type RunningVm, TinyVmView } from "./TinyVmView.tsx"

const REQUEST = "Sign in to the staging shop with the test account, then hand the screen back."

const running: RunningVm = {
  status: "running",
  provider: "sbx",
  sandboxId: "sbx-1",
  template: "desktop",
  profile: "owner",
  control: "agent",
}

const states = {
  agent: running,
  user: { ...running, control: "user", agentWaiting: false },
  waiting: { ...running, control: "user", agentWaiting: true, request: REQUEST },
} satisfies Record<string, RunningVm>

let vm: RunningVm = running
const control = vi.fn<(control: VmControl) => void>()
const stop = vi.fn<(payload: unknown) => void>()
const listeners = new Set<(event: PushEvent) => void>()

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "settings.get") return { result: defaultSettings }
    if (method === "vm.get") return { result: vm }
    if (method === "vm.screen.open") return new Promise(() => {})
    if (method === "vm.stop") {
      stop(payload)
      return { result: null }
    }
    if (method === "vm.control") {
      control((payload as { control: VmControl }).control)
      return { result: vm }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

beforeEach(() => {
  control.mockClear()
  stop.mockClear()
  vm = running
})

afterEach(() => {
  void setLocale("en", { reload: false })
})

let threads = 0
const renderPanel = (width: number) => {
  threads += 1
  return render(
    <RegistryProvider>
      <TooltipProvider>
        <div data-testid="panel" className="flex h-96 flex-col" style={{ width }}>
          <TinyVmView thread={{ id: `t-${threads}` } as Thread} />
        </div>
      </TooltipProvider>
    </RegistryProvider>,
  )
}

const idle = page.getByRole("button", { name: "Stop VM", exact: true })
const armed = page.getByRole("button", { name: "Click again to stop", exact: true })

const boxes = () => {
  const row = document.querySelector("[class*='@container/vm-controls']")!
  const status = row.querySelector("p")!
  return { row, status, items: [...row.querySelectorAll("button, p")].map((item) => item.getBoundingClientRect()) }
}

const expectFits = (label: string) => {
  const { row, items } = boxes()
  const bounds = row.getBoundingClientRect()
  const sorted = items.toSorted((a, b) => a.left - b.left)
  expect(sorted.at(-1)!.right, label).toBeLessThanOrEqual(bounds.right)
  for (const [index, box] of sorted.entries()) {
    expect(box.left, label).toBeGreaterThanOrEqual(index === 0 ? bounds.left : sorted[index - 1]!.right)
  }
}

test("a new VM in the same thread resets an armed Stop", async () => {
  await renderPanel(700)
  await idle.click()
  await expect.element(armed).toBeVisible()
  const threadId = `t-${threads}`
  for (const listener of listeners) listener({ type: "vm.updated", threadId, vm: { ...running, sandboxId: "sbx-2" } })
  await expect.element(idle, { timeout: 1000 }).toBeVisible()
  expect(stop).not.toHaveBeenCalled()
})

function LoadedVm({ threadId }: { threadId: string }) {
  return <output data-testid="loaded">{useAtomValue(threadVmAtom(threadId))._tag}</output>
}

const besideLoadedVm = (threadId: string) => (
  <RegistryProvider>
    <TooltipProvider>
      <LoadedVm threadId="t-other" />
      <div className="flex h-96 flex-col" style={{ width: 700 }}>
        <TinyVmView thread={{ id: threadId } as Thread} />
      </div>
    </TooltipProvider>
  </RegistryProvider>
)

test("switching to a thread whose VM is already loaded resets an armed Stop", async () => {
  const { rerender } = await render(besideLoadedVm("t-first"))
  await expect.element(page.getByTestId("loaded")).toHaveTextContent("Success")
  await idle.click()
  await expect.element(armed).toBeVisible()
  await rerender(besideLoadedVm("t-other"))
  await expect.element(idle, { timeout: 1000 }).toBeVisible()
  expect(stop).not.toHaveBeenCalled()
})

test("a narrow panel keeps names and tooltips on its icon-only buttons", async () => {
  await renderPanel(280)
  await idle.click()
  await expect.element(armed).toBeVisible()
  await expect
    .poll(() => document.querySelector("[data-slot=tooltip-content]")?.textContent)
    .toContain("Click again to stop")
  await userEvent.keyboard("{Escape}")
  await expect.poll(() => document.querySelector("[data-slot=tooltip-content]")).toBeNull()
  await page.getByRole("button", { name: "Take control" }).hover()
  await expect.poll(() => document.querySelector("[data-slot=tooltip-content]")?.textContent).toContain("Take control")
  await page.getByRole("button", { name: "Take control" }).click()
  await expect.poll(() => control.mock.calls).toEqual([["user"]])
  expect(document.querySelector("p[title='Agent has control']")).not.toBeNull()
})

test("a hand-over request shows in full under the row", async () => {
  vm = states.waiting
  await renderPanel(280)
  await expect.element(page.getByText(REQUEST)).toBeVisible()
  expect(document.querySelector("p[title='The agent is waiting for you']")).not.toBeNull()
})

test.each(Locale.literals)("the row fits every width in %s, and arming moves nothing", async (locale) => {
  await loadLocale(locale)
  void setLocale(locale, { reload: false })
  for (const [name, state] of Object.entries(states)) {
    vm = state
    const view = await renderPanel(280)
    await expect.poll(() => document.querySelector("[class*='@container/vm-controls'] output")).not.toBeNull()
    const panel = page.getByTestId("panel").element() as HTMLElement
    for (let width = 280; width <= 760; width += 1) {
      panel.style.width = `${width}px`
      expectFits(`${locale} ${name} ${width}`)
    }
    for (const width of [280, 384, 700]) {
      panel.style.width = `${width}px`
      const before = boxes().items
      const button = [...boxes().row.querySelectorAll("button")].at(-1)!
      await userEvent.click(button)
      await expect.poll(() => boxes().row.querySelector("output")?.textContent).not.toBe("")
      expect(boxes().items, `${locale} ${name} ${width}`).toEqual(before)
      await userEvent.keyboard("{Escape}")
    }
    await view.unmount()
  }
})

test.each(Locale.literals)("the floating header fits every width in %s", async (locale) => {
  await loadLocale(locale)
  void setLocale(locale, { reload: false })
  await page.viewport(1000, 700)
  for (const [name, state] of Object.entries(states)) {
    vm = state
    threads += 1
    const view = await render(
      <RegistryProvider>
        <FloatingVm threadId={`t-${threads}`} />
      </RegistryProvider>,
    )
    await expect.poll(() => document.querySelector("[class*='@container/vm-controls']")).not.toBeNull()
    for (const width of [240, 280, 320, 360, 380, 420, 640, 960]) {
      useUi.getState().setVmFloatingWidth(width)
      await expect.poll(() => Math.round(boxes().row.getBoundingClientRect().width)).toBe(width - 2)
      expectFits(`${locale} ${name} floating ${width}`)
    }
    await view.unmount()
  }
})
