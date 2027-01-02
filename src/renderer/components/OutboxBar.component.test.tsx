import { Schema } from "effect"
import { Toaster } from "sonner"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { cleanup, render } from "vitest-browser-react"
import { type HinacodeBridge, type PushEvent, type RpcEnvelope, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type EnvironmentStatus, type Project, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { clearOutbox } from "../lib/outboxStore.ts"
import { useDrafts } from "../stores/drafts.ts"
import { loadMachines, machineChanged, outbox, startOutbox, useOutbox } from "../stores/outbox.ts"
import { useMessages } from "../stores/messages.ts"
import { useThreads } from "../stores/threads.ts"
import { Composer } from "./Composer.tsx"
import { MissingThread } from "./OutboxBar.tsx"

const MACHINE = "env-build"
const delivered: Array<{ id: string; text: string; files: ReadonlyArray<unknown> }> = []
let status: EnvironmentStatus = "offline"
let answer: () => Promise<RpcEnvelope<unknown>> = async () => ({ result: null })
const listeners = new Set<(event: PushEvent) => void>()

const project = {
  id: "p-remote",
  name: "Shop",
  path: "/srv/shop",
  environmentId: MACHINE,
  createdAt: "2026-11-01T00:00:00.000Z",
} as unknown as Project

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "environments.list")
      return {
        result: {
          clouds: [
            {
              id: MACHINE,
              name: "Build box",
              host: "build.test",
              port: 1,
              relay: null,
              source: "pairing",
              createdAt: "2026-11-01T00:00:00.000Z",
              status,
              lastSeenAt: null,
            },
          ],
        },
      }
    if (method === "projects.list") return { result: [project] }
    if (method === "threads.deliver") {
      const envelope = await answer()
      if ("result" in envelope) delivered.push(payload as (typeof delivered)[number])
      return envelope
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: (listener) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

vi.mock("../lib/environments.ts", async (original) => ({
  ...(await original<typeof import("../lib/environments.ts")>()),
  useThreadEnvironment: () => MACHINE,
}))

const thread: Thread = {
  id: "t-remote",
  projectId: project.id,
  worktreeId: "w-1",
  title: "t",
  provider: "claude",
  model: "claude-sonnet-5-5",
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
  turnEndedAt: "2026-11-01T00:00:00.000Z",
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
}

const connect = (next: EnvironmentStatus) => {
  status = next
  for (const listener of listeners) listener({ type: "environment.status", id: MACHINE, status: next } as PushEvent)
  machineChanged(MACHINE, next)
}

const open = async () => {
  await render(
    <>
      <Toaster />
      <Composer thread={thread} />
    </>,
  )
  const input = page.getByRole("combobox", { name: "Message" })
  await expect.element(input).toBeVisible()
  return input
}

const waiting = page.getByRole("list", { name: "Messages waiting to be sent" })
const editorText = () => [...document.querySelectorAll(".cm-line")].map(({ textContent }) => textContent).join("\n")

beforeEach(async () => {
  await clearOutbox()
  delivered.length = 0
  answer = async () => ({ result: null })
  connect("offline")
  startOutbox()
  await loadMachines()
  useThreads.getState().upsert(thread)
  useMessages.setState({ byThread: {} })
  useDrafts.getState().discard(thread.id)
})

afterEach(() => vi.restoreAllMocks())

test("a message sent offline waits in the thread and goes out once, in order", async () => {
  const input = await open()
  await userEvent.type(input, "first{Enter}")
  await expect.element(waiting.getByText("first")).toBeVisible()
  await userEvent.type(input, "second{Enter}")
  await expect.element(waiting.getByText("second")).toBeVisible()
  await expect.element(waiting.getByText("Sends when Build box is back").first()).toBeVisible()
  expect(useDrafts.getState().byThreadId[thread.id]?.text ?? "").toBe("")
  expect(delivered).toEqual([])

  connect("connected")

  await expect.poll(() => delivered.map(({ text }) => text)).toEqual(["first", "second"])
  await expect.element(waiting).not.toBeInTheDocument()
})

test("pressing Enter twice queues one message", async () => {
  const input = await open()
  await userEvent.type(input, "once")
  const form = document.querySelector<HTMLFormElement>("[data-composer-form]")!
  form.requestSubmit()
  form.requestSubmit()
  await expect.element(waiting.getByText("once")).toBeVisible()
  expect(useOutbox.getState().messages).toHaveLength(1)
})

const holdSaves = () => {
  const add = outbox.enqueue.bind(outbox)
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  vi.spyOn(outbox, "enqueue").mockImplementation(async (message) => {
    await promise
    return add(message)
  })
  return { finish: () => resolve(), fail: () => reject(new Error("Storage is full")) }
}

const typeWithCaretInside = async (input: Awaited<ReturnType<typeof open>>) => {
  await expect.poll(editorText).toBe("")
  await userEvent.type(input, "sent again{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}")
}

test("keeps the text typed while the message is being saved", async () => {
  const saving = holdSaves()
  const input = await open()
  await userEvent.type(input, "sent{Enter}")
  await typeWithCaretInside(input)
  saving.finish()
  await expect.element(waiting.getByText("sent", { exact: true })).toBeVisible()
  await userEvent.keyboard("once ")
  expect(editorText()).toBe("sent once again")
  expect(useDrafts.getState().byThreadId[thread.id]?.text).toBe("sent once again")
})

test("a save that fails puts the text back before what was typed since", async () => {
  const saving = holdSaves()
  const input = await open()
  await userEvent.type(input, "precious{Enter}")
  await typeWithCaretInside(input)
  saving.fail()
  await expect.element(page.getByText(/could not be saved, so it is still in the composer/)).toBeVisible()
  await userEvent.keyboard("once ")
  expect(editorText()).toBe("precious\nsent once again")
})

test("a save that fails keeps the caret at the start of what was typed since", async () => {
  const saving = holdSaves()
  const input = await open()
  await userEvent.type(input, "precious{Enter}")
  await expect.poll(editorText).toBe("")
  await userEvent.type(input, "second{Home}")
  saving.fail()
  await expect.element(page.getByText(/could not be saved, so it is still in the composer/)).toBeVisible()
  await userEvent.keyboard("the ")
  expect(editorText()).toBe("precious\nthe second")
})

test("a second composer on the thread cannot send while the first message is being saved", async () => {
  const saving = holdSaves()
  const input = await open()
  await userEvent.type(input, "first{Enter}")
  await expect.poll(editorText).toBe("")
  await cleanup()
  const reopened = await open()
  await userEvent.type(reopened, "second{Enter}")
  expect(editorText()).toBe("second")
  await expect.element(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled()
  saving.finish()
  await expect.element(waiting.getByText("first")).toBeVisible()
  await userEvent.keyboard("{Enter}")
  await expect.element(waiting.getByText("second")).toBeVisible()
  expect(useOutbox.getState().messages.map(({ text }) => text)).toEqual(["first", "second"])
})

test("the text is in storage until the message is saved, and gone right after", async () => {
  const saving = holdSaves()
  const input = await open()
  await userEvent.type(input, "durable{Enter}")
  await expect.poll(editorText).toBe("")
  const stored = () =>
    Object.values({ ...localStorage })
      .join()
      .includes("durable")
  expect(stored()).toBe(true)
  saving.finish()
  await expect.element(waiting.getByText("durable")).toBeVisible()
  expect(stored()).toBe(false)
})

test("keeps the text in the composer when it cannot be saved", async () => {
  vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(() => {
    throw new DOMException("Storage is full", "QuotaExceededError")
  })
  const input = await open()
  await userEvent.type(input, "precious{Enter}")
  await expect.element(page.getByText(/could not be saved, so it is still in the composer/)).toBeVisible()
  await expect.poll(editorText).toBe("precious")
  expect(useDrafts.getState().byThreadId[thread.id]?.text).toBe("precious")
})

test("a file attached offline goes with the message", async () => {
  const input = await open()
  const transfer = new DataTransfer()
  transfer.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }))
  document
    .querySelector("[data-slot=composer-toolbar]")!
    .dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }))
  await expect.element(page.getByText("notes.txt")).toBeVisible()
  await userEvent.type(input, "see file{Enter}")
  await expect.element(waiting.getByText("see file")).toBeVisible()

  connect("connected")

  await expect
    .poll(() => delivered[0]?.files)
    .toEqual([{ name: "notes.txt", dataUrl: `data:text/plain;base64,${btoa("hello")}` }])
})

test("Edit puts the message back, but never over a draft", async () => {
  const input = await open()
  await userEvent.type(input, "waiting text{Enter}")
  await expect.element(waiting.getByText("waiting text")).toBeVisible()
  await userEvent.type(input, "draft")
  await userEvent.click(waiting.getByRole("button", { name: "Edit in the composer" }))
  await expect.element(page.getByText("Send or clear the text in the composer first.")).toBeVisible()
  expect(useDrafts.getState().byThreadId[thread.id]?.text).toBe("draft")

  useDrafts.getState().discard(thread.id)
  await userEvent.click(waiting.getByRole("button", { name: "Edit in the composer" }))
  await expect.poll(() => useDrafts.getState().byThreadId[thread.id]?.text).toBe("waiting text")
  connect("connected")
  await expect.poll(() => useOutbox.getState().messages).toEqual([])
  expect(delivered).toEqual([])
})

test("a refused message stops the ones behind it until the user removes it", async () => {
  const input = await open()
  await userEvent.type(input, "refused{Enter}")
  await expect.element(waiting.getByText("refused")).toBeVisible()
  await userEvent.type(input, "behind{Enter}")
  await expect.element(waiting.getByText("behind")).toBeVisible()
  answer = async () => ({ error: { tag: "ThreadArchivedError", message: "archived" } })

  connect("connected")

  await expect.element(waiting.getByText("Not sent. The thread was archived.")).toBeVisible()
  await expect.element(waiting.getByText("Waits for the message that was not sent")).toBeVisible()
  expect(delivered).toEqual([])
  answer = async () => ({ result: null })
  await userEvent.click(waiting.getByRole("button", { name: "Remove", exact: true }).first())
  await expect.poll(() => delivered.map(({ text }) => text)).toEqual(["behind"])
})

test("two tabs with the same waiting message send it once", async () => {
  const input = await open()
  await userEvent.type(input, "shared{Enter}")
  await expect.element(waiting.getByText("shared")).toBeVisible()
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  answer = async () => {
    await gate
    return { result: null }
  }
  const { makeOutboxStore, outboxTabs } = await import("../lib/outboxStore.ts")
  const { Outbox } = await import("../../shared/outbox.ts")
  const otherSends: string[] = []
  const other = new Outbox({
    store: makeOutboxStore(outboxTabs()),
    call: async (_machine, method) => {
      otherSends.push(method)
      return undefined as never
    },
    isReachable: () => true,
    newId: () => crypto.randomUUID(),
    now: () => 0,
    describeError: String,
    onChange: () => {},
  })
  connect("connected")
  await expect.poll(() => useOutbox.getState().sending.size).toBe(1)
  await other.wake()
  release()
  await expect.poll(() => delivered.length + otherSends.length).toBe(1)
  await expect.poll(async () => (await makeOutboxStore({ postMessage: () => {} }).list()).length).toBe(0)
  await other.wake()
  expect(delivered.length + otherSends.length).toBe(1)
})

test("a restart keeps a draft that repeats a waiting message", async () => {
  const input = await open()
  await userEvent.type(input, "review{Enter}")
  await expect.element(waiting.getByText("review")).toBeVisible()
  await userEvent.type(input, "review")
  const restarted = vi.spyOn(outbox, "keepMachines")

  startOutbox()

  await expect.poll(() => restarted.mock.calls.length).toBeGreaterThan(0)
  expect(useDrafts.getState().byThreadId[thread.id]?.text).toBe("review")
})

const queue = (text: string) =>
  outbox.enqueue({
    machine: MACHINE,
    threadId: thread.id,
    text,
    attachments: [],
    files: [],
    workspace: null,
    steer: false,
    seen: null,
    reopen: false,
    access: "full",
    stop: null,
  })

test("a thread that is not listed offers Remove but not Edit", async () => {
  await queue("kept")
  await render(<MissingThread threadId={thread.id} />)
  await expect.element(waiting.getByText("kept")).toBeVisible()
  await expect.element(waiting.getByRole("button", { name: "Edit in the composer" })).not.toBeInTheDocument()
  await userEvent.click(waiting.getByRole("button", { name: "Remove", exact: true }))
  await expect.poll(() => useOutbox.getState().messages).toEqual([])
})

test("a message held for wider access goes out with the access shown at Send anyway", async () => {
  const input = await open()
  await userEvent.type(input, "careful{Enter}")
  await expect.element(waiting.getByText("careful")).toBeVisible()
  answer = async () => ({ error: { tag: "ThreadAccessError", message: "wider" } })
  connect("connected")
  await expect
    .element(waiting.getByText("Not sent. The thread now has wider access than when you wrote this."))
    .toBeVisible()
  answer = async () => ({ result: null })
  await userEvent.click(waiting.getByRole("button", { name: "Send anyway" }))
  await expect.poll(() => delivered).toMatchObject([{ text: "careful", access: "full" }])
})

test("Edit and Remove are away while a message is being sent, also after the connection drops", async () => {
  await open()
  await queue("in flight")
  let release = () => {}
  answer = () => new Promise((resolve) => (release = () => resolve({ result: null })))
  connect("connected")
  await expect.poll(() => useOutbox.getState().sending.size).toBe(1)
  connect("offline")
  await expect.element(waiting.getByText("in flight")).toBeVisible()
  await expect.element(waiting.getByRole("button")).not.toBeInTheDocument()
  release()
  await expect.element(waiting).not.toBeInTheDocument()
})

test("Stop holds the waiting messages until the user sends them", async () => {
  const running = { ...thread, status: "running" as const }
  useThreads.getState().upsert(running)
  await render(<Composer thread={running} />)
  await queue("after stop")
  await expect.element(waiting.getByText("after stop")).toBeVisible()
  await userEvent.click(page.getByRole("button", { name: "Stop" }))
  await expect.element(waiting.getByText("Held because you pressed Stop.")).toBeVisible()
  connect("connected")
  await userEvent.click(waiting.getByRole("button", { name: "Send anyway" }))
  await expect.poll(() => delivered.map(({ text }) => text)).toEqual(["after stop"])
})

test("Edit says that the files are kept only until the app closes", async () => {
  await open()
  await outbox.enqueue({
    machine: MACHINE,
    threadId: thread.id,
    text: "with file",
    attachments: [],
    files: [{ name: "notes.txt", dataUrl: `data:text/plain;base64,${btoa("hello")}` }],
    workspace: null,
    steer: false,
    seen: null,
    reopen: false,
    access: "full",
    stop: null,
  })
  await userEvent.click(waiting.getByRole("button", { name: "Edit in the composer" }))
  await expect.element(page.getByText("The files in this message are kept only until you close the app.")).toBeVisible()
})

test("Stop is offered while a message to another machine is being delivered", async () => {
  await open()
  let release = () => {}
  answer = () => new Promise((resolve) => (release = () => resolve({ result: null })))
  connect("connected")
  await queue("slow start")
  await expect.element(page.getByRole("button", { name: "Stop" })).toBeVisible()
  release()
  await expect.element(page.getByRole("button", { name: "Stop" })).not.toBeInTheDocument()
})
