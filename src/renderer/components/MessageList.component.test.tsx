import { Schema } from "effect"
import { Suspense } from "react"
import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { Artifact } from "../../shared/artifact.ts"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Message, type TerminalSession, type Thread } from "../../shared/domain.ts"
import { useArtifacts } from "../stores/artifacts.ts"
import { useDrafts } from "../stores/drafts.ts"
import { useTerminals } from "../stores/terminals.ts"
import { useThreads } from "../stores/threads.ts"
import "../index.css"
import { MessageList } from "./MessageList.tsx"

const plan: Artifact = {
  id: "plan-1",
  kind: "document",
  title: "Login plan",
  entry: "document.md",
  version: 1,
  files: [],
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  threadId: "t-1",
}

let rewindCalls: Array<unknown> = []

const stubThread: Thread = {
  id: "t-1",
  projectId: "p-1",
  worktreeId: null,
  title: "Test",
  provider: "claude",
  accountId: null,
  model: "claude-opus-5-5",
  effort: null,
  fastMode: false,
  accessMode: "auto",
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  turnEndedAt: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
}

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "artifacts.list") return { result: [plan] }
    if (method === "threads.changes") return { result: null }
    if (method === "threads.rewind") {
      rewindCalls.push(payload)
      return {
        result: {
          thread: stubThread,
          restoredPrompt: "edit me again",
          restoredFiles: ["app.ts"],
          removedMessageIds: ["m-user"],
        },
      }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const sent = (text: string, role: Message["role"] = "user") =>
  ({
    id: `m-${role}`,
    threadId: "t-1",
    role,
    parts: [{ type: "text", text }],
    createdAt: "2026-11-01T00:00:00.000Z",
    completedAt: "2026-11-01T00:00:01.000Z",
    usage: null,
    forkPoint: null,
  }) as unknown as Message

test("shows a sent bullet as a dot, the way the composer did", async () => {
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList messages={[sent("- 123\n2. two")]} providerLabel="Claude" />
      </div>
    </Suspense>,
  )
  const bubble = page.getByRole("article", { name: "You" })
  await expect.element(bubble).toHaveTextContent("• 123 2. two")
})

test("blank text between tools leaves the running activity row alone", async () => {
  const message: Message = {
    ...sent("", "assistant"),
    completedAt: null,
    parts: [
      { type: "tool_call", callId: "c1", name: "Bash", input: { command: "ls" }, status: "done" },
      { type: "text", text: "\n\n" },
    ],
  }
  await render(
    <Suspense>
      <MessageList messages={[message]} providerLabel="Claude" showElapsedTime />
    </Suspense>,
  )
  await expect.element(page.getByRole("button", { name: /^Thinking/ })).toBeVisible()
})

test("coming back to the window marks what arrived since", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
  const left = Date.parse("2026-11-01T14:32:00")
  const clock = vi.spyOn(Date, "now").mockReturnValue(left)
  const list = (...texts: ReadonlyArray<string>) => (
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          threadId="t-1"
          providerLabel="Claude"
          messages={[
            { ...sent("", "assistant"), completedAt: null, parts: texts.map((text) => ({ type: "text", text })) },
          ]}
        />
      </div>
    </Suspense>
  )
  const { rerender } = await render(list("Read the handler."))
  focus.mockReturnValue(false)
  window.dispatchEvent(new FocusEvent("blur"))
  await rerender(list("Read the handler.", "Fixed the redirect."))
  await expect.element(page.getByText("Fixed the redirect.")).toBeVisible()
  expect(document.querySelector("[data-left-off]")).toBeNull()

  focus.mockReturnValue(true)
  clock.mockReturnValue(left + 60_000)
  window.dispatchEvent(new FocusEvent("focus"))
  await vi.waitFor(() => expect(document.querySelector("[data-left-off]")?.textContent).toMatch(/^New since /))
  const marker = document.querySelector("[data-left-off]")!
  const follows = (value: string) =>
    marker.compareDocumentPosition(page.getByText(value).element()) & Node.DOCUMENT_POSITION_FOLLOWING
  expect(follows("Read the handler.")).toBe(0)
  expect(follows("Fixed the redirect.")).not.toBe(0)
  vi.restoreAllMocks()
})

const session = (id: string, title: string | null): TerminalSession => ({
  id,
  threadId: "t-1",
  cwd: "/repo",
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  title,
  command: null,
  lastExitCode: null,
})

test("a terminal mention opens that terminal, and a closed one shows no id", async () => {
  useTerminals.setState({
    byThreadId: {
      "t-1": { sessions: [session("term-1", null), session("term-2", "pnpm dev")], activeId: "term-1", open: false },
    },
  })
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            sent("why does @terminal:term-1 fail but not @terminal:gone-1?"),
            sent("The server in @terminal:term-2 printed the error.", "assistant"),
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )
  await expect
    .element(page.getByRole("article", { name: "You" }))
    .toHaveTextContent("why does @Terminal 1 fail but not closed terminal?")

  await page.getByRole("button", { name: "@pnpm dev" }).click()
  expect(useTerminals.getState().byThreadId["t-1"]).toMatchObject({ open: true, activeId: "term-2" })
})

test("an artifact mention shows its title and opens it beside the thread", async () => {
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            sent("follow @artifact:plan-1, not @artifact:gone-1"),
            sent("I updated @artifact:plan-1.", "assistant"),
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )
  await expect
    .element(page.getByRole("article", { name: "You" }))
    .toHaveTextContent("follow @Login plan, not @artifact:gone-1")

  await page.getByRole("button", { name: "@Login plan" }).last().click()
  expect(useArtifacts.getState().selected["t-1"]).toBe("plan-1")
})

test("rewinding a user message offers chat and files when checkpointed and restores the prompt into the composer", async () => {
  rewindCalls = []
  useDrafts.getState().discard("t-1")
  useThreads.getState().upsert(stubThread)
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[{ ...sent("edit me again"), hasCheckpoint: true }, sent("I changed app.ts", "assistant")]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )

  await page.getByRole("button", { name: "Rewind and edit from here" }).click()
  await expect.element(page.getByRole("button", { name: "Rewind chat only" })).toBeVisible()
  await page.getByRole("button", { name: "Rewind chat and files" }).click()

  expect(rewindCalls).toStrictEqual([{ threadId: "t-1", messageId: "m-user", files: "restore" }])
  expect(useDrafts.getState().byThreadId["t-1"]?.text).toBe("edit me again")
})
