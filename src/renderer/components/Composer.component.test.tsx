import { Schema } from "effect"
import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import {
  defaultClientSettings,
  type Message,
  type Project,
  type ProjectRepository,
  type Thread,
} from "../../shared/domain.ts"
import "../index.css"
import { useDrafts } from "../stores/drafts.ts"
import { useMessages } from "../stores/messages.ts"
import { useUi } from "../stores/ui.ts"
import { Composer } from "./Composer.tsx"

const calls: Array<{ method: string; payload: unknown }> = []
const missingFolder = "/tmp/repo/.hinacode-worktrees/repo/kk-fix-login-form-b21a5dbc"

const projectOf = (id: string, repositories: ReadonlyArray<string>): Project => ({
  id,
  name: id,
  rootPath: `/work/${id}`,
  setupScript: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  linearReview: false,
  kind: "folder",
  actions: [],
  repositories,
  repositoryFolders: [],
  ignoredRepositories: [],
})

const many = Array.from({ length: 9 }, (_, index) => `service-${index + 1}`)
const projects = [
  projectOf("acme", ["web", "api", "docs"]),
  projectOf("many", many),
  projectOf("cloned", ["web"]),
  { ...projectOf("remembered", ["web", "api", "docs"]), lastRepositories: ["api", "gone"] },
]

const repositoryOf = (name: string, extra: Partial<ProjectRepository> = {}): ProjectRepository => ({
  name,
  path: `/work/acme/${name}`,
  source: "discovered",
  ignored: false,
  hasCommits: true,
  remote: null,
  missing: false,
  ...extra,
})

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "projects.list") return { result: projects } as never
    if (method === "projects.repositories") {
      const { id } = payload as { id: string }
      if (id === "many") return { result: many.map((name) => repositoryOf(name)) } as never
      if (id === "cloned") return { result: [repositoryOf("web"), repositoryOf("mobile")] } as never
      return {
        result: [
          repositoryOf("web"),
          repositoryOf("api"),
          repositoryOf("docs"),
          repositoryOf("legacy", { ignored: true }),
          repositoryOf("fresh", { hasCommits: false }),
        ],
      } as never
    }
    if (method === "threads.send") return { result: undefined } as never
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "commands.list" && (payload as { threadId: string }).threadId.startsWith("folder-missing"))
      return {
        error: {
          tag: "FolderMissingError",
          message: `The folder ${missingFolder} is missing. It was moved or deleted.`,
        },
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

test("accepts files dropped on the toolbar, not only on the text line", async () => {
  const thread = threadWith("idle", "idle")
  await render(<Composer thread={thread} />)
  const toolbar = document.querySelector("[data-slot=composer-toolbar]")!

  dragFile("dragover", toolbar)
  await expect.element(page.getByText("Drop files to attach")).toBeVisible()

  dragFile("drop", toolbar)
  await expect.element(page.getByText("Drop files to attach")).not.toBeInTheDocument()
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

const unstartedIn = (id: string, projectId: string): Thread => {
  const thread = { ...threadWith(id, "idle"), projectId, worktreeId: null }
  useMessages.setState((state) => ({
    byThread: {
      ...state.byThread,
      [id]: {
        status: "ready",
        messages: [],
        approvals: [],
        questions: [],
        secretRequests: [],
        snapshotId: 1,
        missedFinishes: 0,
      },
    },
  }))
  return thread
}

test("a new thread in a folder of repositories picks which repositories get a worktree", async () => {
  const thread = unstartedIn("multi-pick", "acme")
  useDrafts.getState().setText(thread.id, "Add the field")
  await render(<Composer thread={thread} />)

  await page.getByRole("checkbox", { name: "Worktree" }).click()
  await expect.element(page.getByPlaceholder("Each repository's default branch")).toHaveValue("")
  await page.getByRole("button", { name: "3 repositories" }).click()
  await expect.element(page.getByRole("menuitemcheckbox", { name: /fresh/ })).toHaveAttribute("aria-disabled", "true")
  await expect.element(page.getByRole("menuitemcheckbox", { name: /legacy/ })).toMatchTextContent("Ignored")
  await page.getByRole("menuitemcheckbox", { name: "api" }).click()
  await userEvent.keyboard("{Escape}")
  await expect.element(page.getByRole("button", { name: "2 repositories" })).toBeVisible()
  await page.getByPlaceholder("Each repository's default branch").fill("develop")
  await page.getByRole("button", { name: "Send", exact: true }).click()

  await expect
    .poll(() => calls.find((call) => call.method === "threads.send")?.payload)
    .toMatchObject({
      threadId: thread.id,
      workspace: { mode: "worktree", target: { _tag: "branch", ref: "develop" }, repositories: ["web", "docs"] },
    })
})

test("the next new thread starts from the repositories this send picked", async () => {
  const thread = unstartedIn("multi-next", "acme")
  useDrafts.getState().setText(thread.id, "Add the field")
  await render(<Composer thread={thread} />)
  await page.getByRole("checkbox", { name: "Worktree" }).click()
  const listed = calls.filter((call) => call.method === "projects.list").length
  await page.getByRole("button", { name: "Send", exact: true }).click()

  await expect.poll(() => calls.filter((call) => call.method === "projects.list").length).toBeGreaterThan(listed)
})

test("a repository cloned since the project list loaded can be picked and is sent", async () => {
  const thread = unstartedIn("multi-cloned", "cloned")
  useDrafts.getState().setText(thread.id, "Add the field")
  await render(<Composer thread={thread} />)

  await page.getByRole("checkbox", { name: "Worktree" }).click()
  await page.getByRole("button", { name: "2 repositories" }).click()
  await page.getByRole("menuitemcheckbox", { name: "web" }).click()
  await userEvent.keyboard("{Escape}")
  await page.getByRole("button", { name: "Send", exact: true }).click()

  await expect
    .poll(
      () =>
        calls.find(
          (call) => call.method === "threads.send" && (call.payload as { threadId: string }).threadId === thread.id,
        )?.payload,
    )
    .toMatchObject({ workspace: { mode: "worktree", repositories: ["mobile"] } })
})

test("more than 8 repositories start unchecked, and sending with none asks for one", async () => {
  const thread = unstartedIn("multi-none", "many")
  useDrafts.getState().setText(thread.id, "Add the field")
  await render(<Composer thread={thread} />)

  await page.getByRole("checkbox", { name: "Worktree" }).click()
  await expect.element(page.getByRole("button", { name: "No repositories" })).toBeVisible()
  await page.getByRole("button", { name: "Send", exact: true }).click()

  await expect.element(page.getByText("Pick at least one repository for this thread.")).toBeVisible()
  expect(
    calls.some(
      (call) => call.method === "threads.send" && (call.payload as { threadId: string }).threadId === thread.id,
    ),
  ).toBe(false)
  expect(useDrafts.getState().byThreadId[thread.id]?.text).toBe("Add the field")
})

test("a new thread starts from the repositories last picked in its project that are still usable", async () => {
  const thread = unstartedIn("multi-remembered", "remembered")
  useDrafts.getState().setText(thread.id, "Add the field")
  await render(<Composer thread={thread} />)

  await page.getByRole("checkbox", { name: "Worktree" }).click()
  await page.getByRole("button", { name: "1 repository" }).click()

  await expect.element(page.getByRole("menuitemcheckbox", { name: "api" })).toBeChecked()
  await expect.element(page.getByRole("menuitemcheckbox", { name: "web" })).not.toBeChecked()
  await expect.element(page.getByRole("menuitemcheckbox", { name: "docs" })).not.toBeChecked()
})
