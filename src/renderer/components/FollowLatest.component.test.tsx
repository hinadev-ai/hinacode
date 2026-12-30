import type { LegendListRef } from "@legendapp/list/react"
import { createRef, type ReactElement, Suspense } from "react"
import { beforeEach, expect, test, vi } from "vitest"
import { type Locator, page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Message } from "../../shared/domain.ts"
import "../index.css"
import { ComposerDock } from "../lib/composerDock.ts"
import { MessageList } from "./MessageList.tsx"

vi.mock("../lib/settings.ts", async (original) => ({
  ...(await original<object>()),
  useSettings: () => ({ ...defaultSettings, experimental: { ...defaultSettings.experimental, messageUi: true } }),
}))

const bridge = {
  rpc: async (method: string) =>
    method === "threads.steer"
      ? { result: undefined }
      : method === "clientSettings.get"
        ? { result: defaultClientSettings }
        : { error: { tag: "NotStubbed", message: method } },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
} as unknown as HinacodeBridge
Object.defineProperty(window, "hinacode", { value: bridge })

const LINE = "Another line of the reply.\n\n"
const CODE = `\`\`\`ts\n${"const value = compute(1, 2, 3)\n".repeat(30)}\`\`\`\n\n`
const BLOCK = "```ui\n<button onClick={() => reply('Use the first plan')}>Use this plan</button>\n```\n\n"

let thread = 0
beforeEach(() => {
  thread += 1
  earlier = []
})

const messageOf = (role: Message["role"], text: string, turn = "last") =>
  ({
    id: `follow-${thread}-${turn}-${role}`,
    threadId: `follow-${thread}`,
    role,
    parts: [{ type: "text", text }],
    createdAt: "2026-12-01T00:00:00.000Z",
    completedAt: role === "user" || turn !== "last" ? "2026-12-01T00:00:01.000Z" : null,
    usage: null,
    forkPoint: null,
  }) as unknown as Message

let earlier: ReadonlyArray<Message> = []

const transcript = (text: string | null) => (
  <Suspense>
    <div className="flex h-[640px] w-[640px] flex-col [--dock-height:140px]">
      {text !== null && (
        <MessageList
          messages={[...earlier, messageOf("user", "Which plan?"), messageOf("assistant", text)]}
          providerLabel="Claude"
        />
      )}
    </div>
  </Suspense>
)

let text = ""
let view: Awaited<ReturnType<typeof render>>
const write = (more: string) => {
  text += more
  return view.rerender(transcript(text))
}

const frames = async (count: number) => {
  for (let frame = 0; frame < count; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve))
}
const writeLines = async (count: number) => {
  for (let line = 0; line < count; line += 1) {
    await write(LINE)
    await frames(6)
  }
}

const scroller = () => {
  let element = document.querySelector<HTMLElement>("article[aria-busy]")
  while (element !== null && !/auto|scroll/.test(getComputedStyle(element).overflowY)) element = element.parentElement
  return element!
}
const belowView = () => scroller().scrollHeight - scroller().clientHeight - scroller().scrollTop
const plan = page.getByRole("button", { name: "Use this plan" })
const send = page.getByRole("button", { name: "Send", exact: true })

const press = (button: Locator) => {
  const element = button.element()
  if (!(element instanceof HTMLElement)) throw new Error("not a button")
  element.click()
}

const openStream = async () => {
  text = LINE.repeat(40)
  view = await render(transcript(text))
  await expect.element(page.getByRole("article").last()).toBeVisible()
  await expect.poll(belowView).toBeLessThan(5)
  await writeLines(4)
  await write(BLOCK)
  await expect.element(plan).toBeInTheDocument()
}

test.each(["Send", "Cancel"])("a confirmation stays put while text arrives, and %s follows again", async (name) => {
  await openStream()
  press(plan)
  await expect.element(send).toBeInTheDocument()
  await frames(20)
  const place = send.element().getBoundingClientRect()
  await writeLines(12)
  expect(send.element().getBoundingClientRect().top).toBeCloseTo(place.top, 0)
  expect(place.top).toBeGreaterThan(scroller().getBoundingClientRect().top)
  expect(place.bottom).toBeLessThan(scroller().getBoundingClientRect().bottom)
  await expect.element(send).toBeEnabled()
  expect(belowView()).toBeGreaterThan(100)

  press(page.getByRole("button", { name, exact: true }))
  await expect.element(send).not.toBeInTheDocument()
  await writeLines(4)
  await expect.poll(belowView).toBeLessThan(5)
})

test("a confirmation does not bring back following after the reader scrolled up", async () => {
  await openStream()
  await frames(12)
  scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true, cancelable: true }))
  scroller().scrollTop -= 60
  await frames(6)
  press(plan)
  await frames(20)
  press(page.getByRole("button", { name: "Cancel" }))
  await expect.element(send).not.toBeInTheDocument()
  await frames(12)
  const top = scroller().scrollTop
  await writeLines(8)
  expect(scroller().scrollTop).toBeCloseTo(top, 0)
  expect(belowView()).toBeGreaterThan(100)
})

test("the wheel up over the composer stops following", async () => {
  const dock = createRef<HTMLDivElement>()
  const withDock = (list: ReactElement) => (
    <>
      <div ref={dock} />
      <ComposerDock value={dock}>{list}</ComposerDock>
    </>
  )
  const reply = LINE.repeat(40)
  view = await render(withDock(transcript(reply)))
  await expect.element(page.getByRole("article").last()).toBeVisible()
  await expect.poll(belowView).toBeLessThan(5)
  await frames(12)
  dock.current!.dispatchEvent(new WheelEvent("wheel", { deltaY: -20, bubbles: true, cancelable: true }))
  await frames(6)
  const top = scroller().scrollTop
  for (let lines = 1; lines <= 8; lines += 1) {
    await view.rerender(withDock(transcript(reply + LINE.repeat(lines))))
    await frames(6)
  }
  expect(scroller().scrollTop).toBeCloseTo(top, 0)
  expect(belowView()).toBeGreaterThan(100)
})

test.each([
  ["nothing", LINE.repeat(40) + BLOCK],
  ["text", LINE.repeat(40) + BLOCK + LINE.repeat(4)],
  ["code", LINE.repeat(10) + BLOCK + CODE.repeat(2) + LINE.repeat(3)],
])("a longer thread with a waiting confirmation and %s after it opens at the end", async (_name, reply) => {
  earlier = [
    messageOf("user", "First", "first"),
    messageOf("assistant", CODE + LINE.repeat(30), "first"),
    messageOf("user", "Second", "second"),
    messageOf("assistant", LINE.repeat(50) + CODE, "second"),
  ]
  text = reply
  view = await render(transcript(text))
  await frames(40)
  for (let turn = 0; turn < 40 && plan.elements().length === 0; turn += 1) {
    scroller().dispatchEvent(new WheelEvent("wheel", { deltaY: -150, bubbles: true, cancelable: true }))
    scroller().scrollTop -= 150
    await frames(6)
  }
  press(plan)
  await expect.element(send).toBeInTheDocument()
  await frames(20)
  await view.rerender(transcript(null))
  await expect.element(send).not.toBeInTheDocument()
  await frames(20)
  await view.rerender(transcript(text))
  await frames(90)
  await expect.element(send).toBeInTheDocument()
  expect(belowView()).toBeLessThan(5)

  const top = scroller().scrollTop
  await writeLines(12)
  expect(scroller().scrollTop).toBeCloseTo(top, 0)
})

test("leaving a thread with an open confirmation opens the next one at its end", async () => {
  const listRef = createRef<LegendListRef>()
  const show = (name: string, reply: string) => (
    <Suspense>
      <div className="flex h-[640px] w-[640px] flex-col [--dock-height:140px]">
        <MessageList
          key={name}
          listRef={listRef}
          messages={[messageOf("user", "Which plan?", name), messageOf("assistant", reply, name)]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>
  )
  view = await render(show("waiting", LINE.repeat(40) + BLOCK))
  await expect.element(plan).toBeInTheDocument()
  await frames(20)
  press(plan)
  await expect.element(send).toBeInTheDocument()
  await frames(20)
  await view.rerender(show("next", LINE.repeat(200)))
  await expect.element(send).not.toBeInTheDocument()
  await frames(10)
  for (let sample = 0; sample < 10; sample += 1) {
    expect(belowView()).toBeLessThan(5)
    await frames(3)
  }
})
