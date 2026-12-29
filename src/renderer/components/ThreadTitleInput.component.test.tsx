import { beforeEach, expect, test, vi } from "vitest"
import { cdp, page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Thread } from "../../shared/domain.ts"
import "../index.css"
import { ThreadTitleInput } from "./ThreadMenu.tsx"

const thread: Thread = {
  id: "thread-1",
  projectId: "p-1",
  worktreeId: null,
  title: "Notes",
  provider: "claude",
  model: "opus",
  effort: null,
  fastMode: false,
  accessMode: "full",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  settledAt: null,
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
}

const saved: Array<string> = []
vi.stubGlobal("hinacode", {
  rpc: async (method: string, payload: { title: string }) => {
    if (method !== "threads.update") return { error: { tag: "NotStubbed", message: method } }
    saved.push(payload.title)
    return { result: { ...thread, title: payload.title } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
})

const compose = (text: string) =>
  cdp().send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length })

const pressWhileComposing = async (key: "Enter" | "Escape") => {
  await cdp().send("Input.dispatchKeyEvent", { type: "rawKeyDown", key, code: key, windowsVirtualKeyCode: 229 })
  await cdp().send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: 229 })
}

const title = page.getByRole("textbox", { name: "New name for Notes" })

beforeEach(() => {
  saved.length = 0
})

test("Enter confirms an IME conversion, and the next Enter saves the converted name", async () => {
  const onDone = vi.fn()
  await render(<ThreadTitleInput thread={thread} onDone={onDone} />)
  await expect.element(title).toHaveFocus()

  await compose("にほん")
  await expect.element(title).toHaveValue("にほん")
  await pressWhileComposing("Enter")
  await cdp().send("Input.insertText", { text: "日本" })
  await expect.element(title).toHaveValue("日本")
  expect(onDone).not.toHaveBeenCalled()

  await userEvent.keyboard("{Enter}")
  await expect.poll(() => onDone.mock.calls.length).toBe(1)
  expect(saved).toStrictEqual(["日本"])
})

test("Escape cancels an IME conversion without cancelling the rename", async () => {
  const onDone = vi.fn()
  await render(<ThreadTitleInput thread={thread} onDone={onDone} />)
  await expect.element(title).toHaveFocus()

  await compose("にほん")
  await pressWhileComposing("Escape")
  expect(onDone).not.toHaveBeenCalled()

  await compose("")
  await userEvent.keyboard("{Escape}")
  expect(onDone).toHaveBeenCalledOnce()
  expect(saved).toStrictEqual([])
})
