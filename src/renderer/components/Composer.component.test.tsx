import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router"
import { Schema } from "effect"
import { Toaster } from "sonner"
import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, type RpcEnvelope, RpcMethods, type RpcRequest } from "../../shared/contract.ts"
import {
  defaultClientSettings,
  type Message,
  type PlacedDraft,
  type Thread,
  type ThreadReset,
} from "../../shared/domain.ts"
import "../index.css"
import { selectCommentForms, useChanges } from "../stores/changes.ts"
import { useDrafts } from "../stores/drafts.ts"
import { useMessages } from "../stores/messages.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { Composer } from "./Composer.tsx"

const calls: Array<{ method: string; payload: unknown }> = []
let attachGate: Promise<void> = Promise.resolve()
const missingFolder = "/tmp/repo/.hinacode-worktrees/repo/kk-fix-login-form-b21a5dbc"

let place = async ({ threadId, ...draft }: RpcRequest<"threads.place">): Promise<RpcEnvelope<PlacedDraft>> => ({
  result: { thread: { ...threadWith(threadId, "draft"), worktreeId: null }, ...draft },
})

let resetAnswer: RpcEnvelope<ThreadReset> = { error: { tag: "NotStubbed", message: "threads.reset" } }

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "commands.list" && (payload as { threadId: string }).threadId.startsWith("folder-missing"))
      return {
        error: {
          tag: "FolderMissingError",
          message: `The folder ${missingFolder} is missing. It was moved or deleted.`,
        },
      }
    if (method === "projects.currentBranch") return { result: "main" }
    if (method === "projects.branches") return { result: ["main", "feat/taken", "feat/free"] }
    if (method === "projects.takenBranches") return { result: ["feat/taken"] }
    if (method === "threads.place") return place(payload as RpcRequest<"threads.place">)
    if (method === "threads.send") return { result: undefined }
    if (method === "threads.reset") return resetAnswer
    if (method === "secrets.attach") {
      await attachGate
      return { result: null }
    }
    if (method === "attachments.stage")
      return {
        result: { id: "a-1", name: "notes.txt", path: "/tmp/notes.txt", mime: "text/plain", kind: "file", bytes: 1 },
      }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const threadWith = (id: string, status: Thread["status"]): Thread => ({
  id,
  projectId: "p-1",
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
  status,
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
})

const dragFile = (type: "dragover" | "drop", target: Element) => {
  const transfer = new DataTransfer()
  transfer.items.add(new File(["x"], "notes.txt", { type: "text/plain" }))
  target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
}

test("truncates a long model name instead of running under the toolbar buttons", async () => {
  const thread = { ...threadWith("idle", "idle"), model: "console-openrouter/deepseek/deepseek-v4.1-flash-1017" }
  await render(
    <div style={{ width: 320 }}>
      <Composer thread={thread} />
    </div>,
  )
  const send = page.getByRole("button", { name: "Send", exact: true })
  await expect.element(send).toBeVisible()

  const trigger = document.querySelector("[data-slot=composer-actions] [aria-haspopup]")!
  const actions = document.querySelector("[data-slot=composer-actions]")!
  expect(trigger.getBoundingClientRect().right).toBeLessThanOrEqual(actions.getBoundingClientRect().right)
})

test.each([null, "high"])("keeps the toolbar controls apart in a narrow split pane at effort %s", async (effort) => {
  const thread = { ...threadWith("narrow", "idle"), effort }
  useMessages.setState({
    byThread: {
      narrow: {
        status: "ready",
        messages: [{ role: "assistant", parts: [], usage: { context: { usedTokens: 142_000, maxTokens: 200_000 } } }],
      },
    } as unknown as ReturnType<typeof useMessages.getState>["byThread"],
  })
  await render(
    <div className="[container:thread/size]" style={{ width: 246, height: 400 }}>
      <Composer thread={thread} />
    </div>,
  )
  await expect.element(page.getByRole("button", { name: "Send", exact: true })).toBeVisible()

  const actions = document.querySelector("[data-slot=composer-actions]")!
  const lock = actions.querySelector("[aria-label^='Model:'] > :last-child")!
  expect(lock.getBoundingClientRect().right).toBeLessThanOrEqual(actions.getBoundingClientRect().right)
})

test("accepts files dropped on the toolbar, not only on the text line", async () => {
  const thread = threadWith("idle", "idle")
  await render(<Composer thread={thread} />)
  const toolbar = document.querySelector("[data-slot=composer-toolbar]")!

  dragFile("dragover", toolbar)
  await expect.element(page.getByText("Drop files to attach, or folders to add their paths")).toBeVisible()

  dragFile("drop", toolbar)
  await expect.element(page.getByText("Drop files to attach, or folders to add their paths")).not.toBeInTheDocument()
  await expect.poll(() => useDrafts.getState().byThreadId[thread.id]?.attachments.length).toBe(1)
  expect(calls.find((call) => call.method === "attachments.stage")?.payload).toMatchObject({
    threadId: thread.id,
    source: { name: "notes.txt" },
  })
})

test("a missing folder shows one Folder missing link to Details instead of its path", async () => {
  const thread = threadWith("folder-missing", "idle")
  await render(<Composer thread={thread} />)

  const notice = page.getByRole("button", { name: "Folder missing", exact: true })
  await expect.element(notice).toBeVisible()
  await expect.element(page.getByText(missingFolder, { exact: false })).not.toBeInTheDocument()

  await notice.click()
  expect(useUi.getState().sidePanelViews[thread.id]).toBe("details")
})

test("a new thread whose project folder is missing still says why commands did not load", async () => {
  const thread = { ...threadWith("folder-missing-draft", "idle"), worktreeId: null }
  useMessages.setState({
    byThread: {
      [thread.id]: {
        status: "ready",
        messages: [],
        approvals: [],
        questions: [],
        secretRequests: [],
        snapshotId: 1,
        missedFinishes: 0,
      },
    },
  })
  await render(<Composer thread={thread} />)

  await expect
    .element(page.getByText("Could not load commands and skills: The folder was moved or deleted."))
    .toBeVisible()
  await expect.element(page.getByText(missingFolder, { exact: false })).not.toBeInTheDocument()
})

test("Folder missing in a side chat opens Details for the thread it belongs to", async () => {
  const thread = { ...threadWith("folder-missing-side", "idle"), sideOf: "main-thread" }
  await render(<Composer thread={thread} />)

  await page.getByRole("button", { name: "Folder missing", exact: true }).click()
  expect(useUi.getState().sidePanelViews["main-thread"]).toBe("details")
})

test("a started thread on the project root keeps the commands line, since Details has no missing hint for it", async () => {
  const thread = { ...threadWith("folder-missing-root", "idle"), worktreeId: null }
  useMessages.setState({
    byThread: {
      [thread.id]: {
        status: "ready",
        messages: [{ role: "user", parts: [] } as unknown as Message],
        approvals: [],
        questions: [],
        secretRequests: [],
        snapshotId: 1,
        missedFinishes: 0,
      },
    },
  })
  await render(<Composer thread={thread} />)

  await expect
    .element(page.getByText("Could not load commands and skills: The folder was moved or deleted."))
    .toBeVisible()
  await expect.element(page.getByRole("button", { name: "Folder missing", exact: true })).not.toBeInTheDocument()
})

const pastedKey = `sk-proj-${"a1B2c3D4e5F6g7H8".repeat(3)}`

const pasteText = (text: string) => {
  const clipboardData = new DataTransfer()
  clipboardData.setData("text/plain", text)
  document
    .querySelector(".cm-content")!
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }))
}

const draftText = (threadId: string) => useDrafts.getState().byThreadId[threadId]?.text

const attachCalls = () => calls.filter((call) => call.method === "secrets.attach").map((call) => call.payload)

test("a pasted API key can be saved as a secret, leaving a mention in the draft", async () => {
  const thread = threadWith("paste-save", "idle")
  await render(<Composer thread={thread} />)
  await page.getByRole("combobox", { name: "Message" }).click()

  pasteText(`deploy with ${pastedKey}`)
  await expect.element(page.getByText("This looks like a secret")).toBeVisible()
  await page.getByRole("textbox", { name: /^Name for / }).fill("PROD_OPENAI_KEY")
  await page.getByRole("button", { name: "Save as secret" }).click()

  await expect.poll(() => draftText(thread.id)).toBe("deploy with @secret:PROD_OPENAI_KEY")
  expect(attachCalls()).toContainEqual({ threadId: thread.id, name: "PROD_OPENAI_KEY", value: pastedKey })
  await expect.element(page.getByText("This looks like a secret")).not.toBeInTheDocument()
})

test("Keep as text leaves a pasted key in the draft and closes the review", async () => {
  const thread = threadWith("paste-keep", "idle")
  await render(<Composer thread={thread} />)
  await page.getByRole("combobox", { name: "Message" }).click()

  pasteText(pastedKey)
  await page.getByRole("button", { name: "Keep as text" }).click()

  await expect.element(page.getByText("This looks like a secret")).not.toBeInTheDocument()
  expect(draftText(thread.id)).toBe(pastedKey)
  expect(attachCalls()).not.toContainEqual(expect.objectContaining({ threadId: thread.id }))
})

test("the review closes once the pasted key is deleted from the draft", async () => {
  const thread = threadWith("paste-delete", "idle")
  await render(<Composer thread={thread} />)
  await page.getByRole("combobox", { name: "Message" }).click()

  pasteText(pastedKey)
  await expect.element(page.getByText("This looks like a secret")).toBeVisible()
  useDrafts.getState().setText(thread.id, "never mind")

  await expect.element(page.getByText("This looks like a secret")).not.toBeInTheDocument()
})

test("a duplicate or invalid name blocks saving pasted secrets", async () => {
  const thread = threadWith("paste-names", "idle")
  await render(<Composer thread={thread} />)
  await page.getByRole("combobox", { name: "Message" }).click()

  pasteText(`ANTHROPIC_API_KEY=sk-ant-${"a1B2c3D4".repeat(4)}\nOPENAI_API_KEY=${pastedKey}`)
  await expect.element(page.getByText("These look like secrets")).toBeVisible()
  const names = page.getByRole("textbox", { name: /^Name for / })
  await names.nth(1).fill("ANTHROPIC_API_KEY")
  await expect.element(page.getByText("Another secret here has this name.")).toBeVisible()
  await names.nth(1).fill("has space")
  await expect
    .element(page.getByText("Use letters, digits, dashes and underscores, up to 64 characters."))
    .toBeVisible()

  await page.getByRole("button", { name: "Save as secrets" }).click()
  expect(attachCalls()).not.toContainEqual(expect.objectContaining({ threadId: thread.id }))
})

test("Add a secret stores the value and inserts only its mention", async () => {
  const thread = threadWith("attach", "idle")
  await render(<Composer thread={thread} />)

  await page.getByRole("button", { name: "Add a secret" }).click()
  await page.getByRole("textbox", { name: "Name" }).fill("STRIPE_API_KEY")
  await page.getByLabelText("Value").fill("rk_test_value")
  await page.getByRole("button", { name: "Add", exact: true }).click()

  await expect.poll(() => draftText(thread.id)).toBe("@secret:STRIPE_API_KEY ")
  expect(attachCalls()).toContainEqual({ threadId: thread.id, name: "STRIPE_API_KEY", value: "rk_test_value" })
  expect(calls.some((call) => call.method === "threads.send")).toBe(false)
})

test("Enter does not send the pasted key while it is still being saved", async () => {
  const thread = threadWith("paste-slow", "idle")
  let release = () => {}
  attachGate = new Promise((done) => (release = done))
  await render(<Composer thread={thread} />)
  await page.getByRole("combobox", { name: "Message" }).click()

  pasteText(`try ${pastedKey}`)
  await page.getByRole("button", { name: "Save as secret" }).click()
  await expect.poll(() => attachCalls()).toContainEqual(expect.objectContaining({ threadId: thread.id }))
  await page.getByRole("combobox", { name: "Message" }).click()
  await userEvent.keyboard("{Enter}")
  expect(calls.some((call) => call.method === "threads.send")).toBe(false)

  release()
  attachGate = Promise.resolve()
  await expect.poll(() => draftText(thread.id)).toBe("try @secret:OPENAI_API_KEY")
})

test("a pasted key's review stays with its thread when the composer switches threads", async () => {
  const first = threadWith("paste-first", "idle")
  const second = threadWith("paste-second", "idle")
  const screen = await render(<Composer thread={first} />)
  await page.getByRole("combobox", { name: "Message" }).click()
  pasteText(pastedKey)
  await expect.element(page.getByText("This looks like a secret")).toBeVisible()

  useDrafts.getState().setText(second.id, pastedKey)
  await screen.rerender(<Composer thread={second} />)
  await expect.element(page.getByText("This looks like a secret")).not.toBeInTheDocument()

  await screen.rerender(<Composer thread={first} />)
  await expect.element(page.getByText("This looks like a secret")).toBeVisible()
})

const renderDraft = async (threadId: string, text: string) => {
  const thread = { ...threadWith(threadId, "draft"), worktreeId: null }
  useDrafts.getState().setText(threadId, text)
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/", component: () => <Composer thread={thread} /> }),
      createRoute({ getParentRoute: () => root, path: "/thread/$threadId", component: () => <p>moved</p> }),
      createRoute({ getParentRoute: () => root, path: "/elsewhere", component: () => <Toaster /> }),
    ]),
    history: createMemoryHistory(),
  })
  await render(<RouterProvider router={router as never} />)
  await page.getByRole("button", { name: "Send" }).click()
  return router
}

test("a new thread that belongs in the cloud is sent there, and the window follows it", async () => {
  const gate = Promise.withResolvers<void>()
  place = async ({ threadId: _threadId, ...draft }) => {
    await gate.promise
    return { result: { thread: threadWith("on-a-sandbox", "draft"), ...draft } }
  }
  const router = await renderDraft("to-the-cloud", "Fix login")
  await expect.element(page.getByText("Starting a cloud sandbox…")).toBeVisible()
  expect(calls.some(({ method }) => method === "threads.send")).toBe(false)
  useDrafts.getState().setText("to-the-cloud", "And the tests")
  gate.resolve()
  await expect.poll(() => router.state.location.pathname).toBe("/thread/on-a-sandbox")
  expect(useDrafts.getState().byThreadId).toMatchObject({ "on-a-sandbox": { text: "And the tests" } })
  await expect
    .poll(() => calls.find(({ method }) => method === "threads.send")?.payload)
    .toMatchObject({ threadId: "on-a-sandbox", prompt: "Fix login" })
})

test("a race that moves to the cloud leaves this machine's accounts behind", async () => {
  calls.length = 0
  place = async ({ threadId: _threadId, ...draft }) => ({
    result: { thread: threadWith("racing-on-a-sandbox", "draft"), ...draft },
  })
  useMessages.setState((state) => ({
    byThread: { ...state.byThread, "race-to-the-cloud": { status: "ready", messages: [] } as never },
  }))
  useDrafts.getState().toggleRaceContender("race-to-the-cloud", {
    provider: "codex",
    model: "gpt-6.3-astra",
    accountId: "account-here",
  })
  await renderDraft("race-to-the-cloud", "Fix login")
  await expect
    .poll(() => calls.find(({ method }) => method === "threads.race")?.payload)
    .toMatchObject({
      threadId: "racing-on-a-sandbox",
      contenders: [{ provider: "codex", model: "gpt-6.3-astra", accountId: null }],
    })
})

test("a cloud start that fails keeps the text, says why, and sends nothing", async () => {
  calls.length = 0
  place = async () => ({ error: { tag: "SandboxError", message: "boat is down" } })
  await renderDraft("cloud-is-down", "Fix login")
  await expect.element(page.getByText("boat is down")).toBeVisible()
  expect(useDrafts.getState().byThreadId["cloud-is-down"]?.text).toBe("Fix login")
  expect(calls.some(({ method }) => method === "threads.send")).toBe(false)
})

test("a reload while a cloud sandbox starts brings the text back", async () => {
  const gate = Promise.withResolvers<void>()
  place = async ({ threadId, ...draft }) => {
    await gate.promise
    return { result: { thread: threadWith(threadId, "draft"), ...draft } }
  }
  await renderDraft("reloaded", "Fix login")
  await expect.element(page.getByText("Starting a cloud sandbox…")).toBeVisible()
  await expect.element(page.getByRole("button", { name: "Send" })).toBeDisabled()
  expect(useDrafts.getState().byThreadId["reloaded"]).toBeUndefined()
  await useDrafts.persist.rehydrate()
  expect(useDrafts.getState().byThreadId["reloaded"]?.text).toBe("Fix login")
  useDrafts.getState().discard("reloaded")
  gate.resolve()
  await expect.poll(() => useDrafts.getState().placing).toEqual({})
})

test("a cloud start does not pull the user off another page, and its failure is told there", async () => {
  calls.length = 0
  const gate = Promise.withResolvers<void>()
  place = async () => {
    await gate.promise
    return { error: { tag: "SandboxError", message: "boat went away" } }
  }
  const router = await renderDraft("left-alone", "Fix login")
  await expect.poll(() => calls.some(({ method }) => method === "threads.place")).toBe(true)
  await router.navigate({ to: "/elsewhere" as never })
  gate.resolve()
  await expect.element(page.getByText("boat went away")).toBeVisible()
  expect(router.state.location.pathname).toBe("/elsewhere")
  expect(useDrafts.getState().byThreadId["left-alone"]?.text).toBe("Fix login")
})

const sendToWorkspace = async (threadId: string, worktreeId: string | null) => {
  place = async ({ threadId: _threadId, ...draft }) => ({
    result: { thread: { ...threadWith(threadId, "draft"), worktreeId: null }, ...draft },
  })
  useMessages.setState((state) => ({
    byThread: { ...state.byThread, [threadId]: { status: "ready", messages: [] } as never },
  }))
  useDrafts.getState().setWorkspace(threadId, { mode: "local", ref: "feat/taken" })
  useThreads.getState().upsert({ ...threadWith(threadId, "running"), worktreeId })
  calls.length = 0
  await render(<Toaster />)
  await renderDraft(threadId, "Fix login")
  await expect.poll(() => calls.some(({ method }) => method === "threads.send")).toBe(true)
}

test("says so when the picked branch puts the thread in an existing worktree", async () => {
  await sendToWorkspace("in-existing-worktree", "w-1")
  await expect.element(page.getByText("This thread works in the branch's existing worktree.")).toBeVisible()
})

test("says nothing about worktrees when the root switched to the picked branch", async () => {
  await sendToWorkspace("in-the-root", null)
  await expect.poll(() => calls.some(({ method }) => method === "projects.currentBranch")).toBe(true)
  await expect.element(page.getByText("existing worktree")).not.toBeInTheDocument()
})

test("the branch list marks the branches that live in another worktree", async () => {
  useMessages.setState((state) => ({
    byThread: { ...state.byThread, "picks-a-branch": { status: "ready", messages: [] } as never },
  }))
  useDrafts.getState().setWorkspace("picks-a-branch", { mode: "local", ref: "feat" })
  await render(
    <RouterProvider
      router={
        createRouter({
          routeTree: createRootRoute({
            component: () => <Composer thread={{ ...threadWith("picks-a-branch", "draft"), worktreeId: null }} />,
          }),
          history: createMemoryHistory(),
        }) as never
      }
    />,
  )
  await page.getByRole("combobox", { name: "Branch or pull request" }).click()
  await expect.element(page.getByRole("option", { name: "feat/taken In a worktree" })).toBeVisible()
  await expect.element(page.getByRole("option", { name: "feat/free", exact: true })).toBeVisible()
})

const typeReset = async (thread: Thread) => {
  useThreads.getState().upsert(thread)
  useDrafts.getState().setText(thread.id, "/reset")
  calls.length = 0
  await render(<Composer thread={thread} />)
  await page.getByRole("button", { name: /^(Send|Queue)/ }).click()
}

test("/reset asks once, then resets instead of sending", async () => {
  const thread = threadWith("resets", "idle")
  resetAnswer = { result: { thread, archived: { ...thread, id: "resets-old", status: "archived" } } }
  await typeReset(thread)

  const dialog = page.getByRole("alertdialog", { name: "Reset this conversation?" })
  await expect.element(dialog).toBeVisible()
  expect(calls.some(({ method }) => method === "threads.reset")).toBe(false)
  await dialog.getByRole("button", { name: "Reset" }).click()

  await expect.element(dialog).not.toBeInTheDocument()
  expect(calls.filter(({ method }) => method === "threads.reset")).toHaveLength(1)
  expect(calls.some(({ method }) => ["threads.send", "threads.queue", "threads.steer"].includes(method))).toBe(false)
  expect(useDrafts.getState().byThreadId["resets"]?.text ?? "").toBe("")
  expect(useThreads.getState().byId["resets-old"]?.status).toBe("archived")
})

test("cancelling /reset changes nothing and keeps the text", async () => {
  await typeReset(threadWith("keeps", "running"))
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument()
  expect(calls.some(({ method }) => method.startsWith("threads.") && method !== "threads.warm")).toBe(false)
  expect(useDrafts.getState().byThreadId["keeps"]?.text).toBe("/reset")
})

test("/reset in a side chat explains itself and reaches no agent", async () => {
  await typeReset({ ...threadWith("reset-side", "idle"), sideOf: "main-thread" })
  await expect.element(page.getByText("Side chats can't be reset. Start a new side chat instead.")).toBeVisible()
  expect(calls.some(({ method }) => ["threads.send", "threads.queue", "threads.steer"].includes(method))).toBe(false)
})

test("/reset cannot be scheduled", async () => {
  await typeReset(threadWith("reset-later", "idle"))
  await page.getByRole("button", { name: "Cancel" }).click()
  await expect.element(page.getByRole("button", { name: /schedule/i })).toBeDisabled()
})

test("Send takes the text of open comment edits and leaves an unfinished new comment open", async () => {
  const thread = threadWith("editing-comments", "idle")
  const { addComment, setText } = useDrafts.getState()
  const lines = { path: "cart.ts", startLine: 1, endLine: 1, code: "let sum = 0" }
  addComment(thread.id, { ...lines, id: "edited", body: "old text" })
  addComment(thread.id, { ...lines, path: "shop.ts", id: "emptied", body: "saved text" })
  setText(thread.id, "please fix")
  const { openCommentForm, typeComment } = useChanges.getState()
  const held = (path: string) => ({ file: { path, status: "modified" as const }, patch: "" })
  openCommentForm(thread.id, "worktree", {
    id: "f-1",
    target: { kind: "edit", commentId: "edited", savedBody: "old text" },
    held: held("cart.ts"),
  })
  openCommentForm(thread.id, "worktree", {
    id: "f-2",
    target: { kind: "edit", commentId: "emptied", savedBody: "saved text" },
    held: held("shop.ts"),
  })
  openCommentForm(thread.id, "worktree", {
    id: "f-3",
    target: { kind: "new", side: "RIGHT", startLine: 4, endLine: 4 },
    held: held("new.ts"),
  })
  typeComment("f-1", "new text")
  typeComment("f-2", " ")
  typeComment("f-3", "unfinished")

  await render(<Composer thread={thread} />)
  await page.getByRole("button", { name: "Send", exact: true }).click()
  const prompt = () =>
    (
      calls.find(
        ({ method, payload }) =>
          method === "threads.send" && (payload as RpcRequest<"threads.send">).threadId === thread.id,
      )?.payload as RpcRequest<"threads.send"> | undefined
    )?.prompt
  await expect.poll(prompt).toContain("new text")
  expect(prompt()).toContain("saved text")
  expect(prompt()).not.toContain("old text")
  expect(prompt()).not.toContain("unfinished")
  expect(Object.keys(selectCommentForms(thread.id, "worktree")(useChanges.getState()))).toEqual(["new.ts"])
  expect(useChanges.getState().typedComments["f-3"]).toBe("unfinished")
})
