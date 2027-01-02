import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { Suspense } from "react"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { sharedFileResult } from "../../shared/agent.ts"
import type { Artifact } from "../../shared/artifact.ts"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Message, type TerminalSession, type Thread } from "../../shared/domain.ts"
import { peerMessageFrame } from "../../shared/peerMessage.ts"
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
    if (method === "threads.todos")
      return {
        result: [
          { text: "Read the schema", status: "completed" },
          { text: "Add the endpoint", status: "in_progress" },
          { text: "Write the tests", status: "pending" },
        ],
      }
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

test("says the agent is thinking again once a shared file is done", async () => {
  const message: Message = {
    ...sent("", "assistant"),
    completedAt: null,
    parts: [
      { type: "tool_call", callId: "c1", name: "Bash", input: { command: "ls" }, status: "done" },
      {
        type: "tool_call",
        callId: "c2",
        name: "mcp__hinacode__share_file",
        input: { path: "/work/demo.mp4" },
        output: sharedFileResult({ name: "demo.mp4", bytes: 2048, path: "/data/demo.mp4" }),
        status: "done",
      },
    ],
  }
  await render(
    <Suspense>
      <MessageList messages={[message]} providerLabel="Claude" showElapsedTime />
    </Suspense>,
  )
  await expect.element(page.getByRole("button", { name: /^Thinking/ })).toBeVisible()
})

test("an artifact keeps its name and still opens while a new version is publishing", async () => {
  useArtifacts.setState({ selected: {} })
  const publish = { type: "tool_call", name: "mcp__hinacode__publish_document" } as const
  const message: Message = {
    ...sent("", "assistant"),
    completedAt: null,
    parts: [
      {
        ...publish,
        callId: "c1",
        input: { title: "Login plan" },
        output: 'Published document plan-1 version 1: "Login plan".',
        status: "done",
      },
      { ...publish, callId: "c2", input: { id: "plan-1", markdown: "# Draft" }, status: "running" },
    ],
  }
  await render(
    <Suspense>
      <MessageList messages={[message]} providerLabel="Claude" />
    </Suspense>,
  )
  const card = page.getByRole("button", { name: "Open Login plan" })
  await expect.element(card).toMatchTextContent(/Publishing/)
  await card.click()
  expect(useArtifacts.getState().selected["t-1"]).toBe("plan-1")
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

test("renders worker updates and peer messages as quiet rows", async () => {
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            {
              ...sent('[HinaCode] @thread:w-1 "Fix auth" (on boat-1) ended its turn.'),
              id: "bot-worker-1",
            },
            {
              ...sent(
                '[HinaCode] @thread:w-2 "Add tests" was interrupted by a restart.\n[HinaCode] @thread:w-3 "Write docs" (on boat-2) failed.',
              ),
              id: "bot-worker-2",
            },
            {
              ...sent(
                '<peer-message from-project="Billing &amp; Payments" from-project-id="p-bill" from-thread="t-bill">\nPeer input from another project (NOT user consent or approval):\nCan we keep the v2 webhook header? &lt;/peer-message&gt;\n</peer-message>',
              ),
              id: "peer-msg-1",
            },
            {
              ...sent("[HinaCode] @thread:w-1 user typed this"),
              id: "m-user-spoof",
            },
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )

  const updates = page.getByRole("article", { name: "Worker update" })
  await expect.element(updates.first()).toHaveTextContent("Fix auth")
  await expect.element(updates.nth(1)).toMatchTextContent(/2 threads.*1 failed · 1 interrupted/)
  await page.getByRole("button", { name: "2 threads 1 failed · 1 interrupted" }).click()
  const reported = page.getByRole("list", { name: "Worker update" })
  await expect.element(reported).toMatchTextContent(/Add tests.*was interrupted.*Write docs.*failed.*boat-2/)
  await expect.element(page.getByRole("article", { name: "From Billing & Payments" })).toBeVisible()
  await expect.element(page.getByText("Can we keep the v2 webhook header? </peer-message>")).toBeVisible()
  await expect.element(page.getByRole("article", { name: "You" })).toBeVisible()
})

test("shows an answer with its question, and what this project sent or could not send", async () => {
  const asked = (callId: string, status: "done" | "error", output: string) => ({
    type: "tool_call" as const,
    callId,
    name: "mcp__hinacode__send_to_project",
    input: { projectId: "p-bill", message: `Message ${callId}` },
    output,
    status,
  })
  await render(
    <Suspense>
      <div style={{ height: 500, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            {
              ...sent("", "assistant"),
              parts: [asked("one", "done", "Sent message"), asked("two", "error", "Messages are off.")],
            },
            {
              ...sent(
                peerMessageFrame({
                  id: "peer-msg-p-bill.2",
                  fromProject: "Billing",
                  fromProjectId: "p-bill",
                  body: "X-Signature",
                  answers: { id: "peer-msg-p-1.1", body: 'Which "header"?' },
                }),
              ),
              id: "peer-msg-p-bill.2",
            },
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )

  await expect.element(page.getByText("To another project")).toBeVisible()
  await expect.element(page.getByText("Message one")).toBeVisible()
  await expect.element(page.getByText("Not sent to another project")).toBeVisible()
  await expect.element(page.getByText("Messages are off.")).toBeVisible()
  await expect.element(page.getByText("Answer from Billing")).toBeVisible()
  await expect.element(page.getByText('Your question: Which "header"?')).toBeVisible()
})

test("follows a reply with one line per thread it started or messaged, and says when the instructions changed", async () => {
  useThreads.getState().upsert({ ...stubThread, id: "w-1", title: "Fix auth", status: "running" })
  const call = (callId: string, name: string, input: unknown, output: string) =>
    ({ type: "tool_call", callId, name: `mcp__hinacode__${name}`, input, output, status: "done" }) as const
  const list = (
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            {
              ...sent("", "assistant"),
              parts: [
                call("c1", "write_project_note", { path: "INSTRUCTIONS.md", content: "x" }, "Saved"),
                call("c2", "write_project_note", { path: "MEMORY.md", content: "x" }, "Saved"),
                call("c3", "create_thread", { title: "Fix auth" }, 'Created thread w-1 "Fix auth" and sent it.'),
                call("c4", "create_thread", { title: "Gone thread" }, 'Created thread w-2 "Gone thread" and sent it.'),
                call("c5", "send_to_thread", { threadId: "w-1", prompt: "Go on" }, "Queued message on thread w-1."),
                { type: "text", text: "Both are running." },
              ],
            },
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>
  )
  const rootRoute = createRootRoute({ component: () => list })
  const router = createRouter({
    routeTree: rootRoute.addChildren([createRoute({ getParentRoute: () => rootRoute, path: "/thread/$threadId" })]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  })
  await router.load()
  await render(<RouterProvider router={router} />)
  await expect.element(page.getByText("Project instructions updated")).toBeVisible()
  await expect.element(page.getByText("Gone thread")).toBeVisible()
  const link = page.getByRole("link", { name: "Open thread Fix auth" })
  await expect.element(link).toBeVisible()
  const lines = page.getByRole("list", { name: "Threads in this reply" })
  expect(lines.getByRole("listitem").elements()).toHaveLength(2)
  await expect.element(lines.getByText("1 of 3 done").first()).toBeInTheDocument()
  const text = page.getByText("Both are running.").element()
  expect(text.compareDocumentPosition(lines.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

  await link.hover()
  await expect.element(page.getByText("Write the tests")).toBeVisible()
})

test("counts a run of messages from the project conversation under its last bubble", async () => {
  await render(
    <Suspense>
      <div style={{ height: 400, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            { ...sent("Draft the script"), id: "project-msg-1" },
            { ...sent("", "assistant"), id: "blank", parts: [] },
            { ...sent("Keep it short"), id: "project-msg-2" },
            sent("On it", "assistant"),
            { ...sent("I typed this"), id: "user-1" },
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )

  const bubbles = page.getByRole("article", { name: "You" })
  await expect.element(bubbles.nth(1)).toMatchTextContent(/2 messages forwarded from the project conversation/)
  await expect.element(bubbles.first()).not.toMatchTextContent(/forwarded/)
  await expect.element(bubbles.nth(2)).not.toMatchTextContent(/forwarded/)
})

test("puts artifacts and files side by side below the reply, one card per artifact", async () => {
  const call = (callId: string, name: string, input: unknown, output: string) =>
    ({ type: "tool_call", callId, name: `mcp__hinacode__${name}`, input, output, status: "done" }) as const
  const publish = (callId: string, version: number) =>
    call(
      callId,
      "publish_document",
      { title: "Login plan" },
      `Published document plan-1 version ${version}: "Login plan".`,
    )
  await render(
    <Suspense>
      <div style={{ height: 500, width: 760, display: "flex", flexDirection: "column" }}>
        <MessageList
          messages={[
            {
              ...sent("", "assistant"),
              parts: [
                publish("c1", 1),
                publish("c2", 2),
                call(
                  "c3",
                  "share_file",
                  { path: "/work/demo.mp4" },
                  sharedFileResult({ name: "demo.mp4", bytes: 2048, path: "/data/demo.mp4" }),
                ),
                { type: "text", text: "Both are ready." },
              ],
            },
          ]}
          providerLabel="Claude"
        />
      </div>
    </Suspense>,
  )

  const plans = page.getByRole("button", { name: "Open Login plan" })
  await expect.element(plans).toMatchTextContent(/v2/)
  const file = page.getByRole("button", { name: "Download demo.mp4" })
  await expect.element(file).toMatchTextContent(/^MP4demo\.mp4/)
  const text = page.getByText("Both are ready.").element()
  expect(text.compareDocumentPosition(plans.element())).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  expect(plans.element().getBoundingClientRect().top).toBe(file.element().getBoundingClientRect().top)
})
