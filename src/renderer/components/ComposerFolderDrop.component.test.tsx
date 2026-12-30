import { Schema } from "effect"
import { Toaster } from "sonner"
import { beforeEach, expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, defaultSettings, type Project, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { useDrafts } from "../stores/drafts.ts"
import { useThreads } from "../stores/threads.ts"
import { Composer } from "./Composer.tsx"

const projectWith = (id: string, rest: Partial<Project> = {}): Project => ({
  id,
  name: id,
  rootPath: `/srv/${id}`,
  kind: "folder",
  setupScript: null,
  linearReview: false,
  folderIds: [],
  actions: [],
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...rest,
})

const projects = [
  projectWith("local"),
  projectWith("remote", { environmentId: "other-machine" }),
  projectWith("on-github", { repository: "acme/app" }),
  projectWith("cloud-owner", { kind: "bot", placement: "cloud" }),
  projectWith("auto-owner", { kind: "bot", placement: "auto" }),
]

const NO_PATH = "no-path"
const runtime: { kind: "desktop" | "web" } = { kind: "desktop" }
const rpc = vi.fn(async (method: string, payload: unknown) => {
  if (method === "projects.list") return { result: projects }
  if (method === "clientSettings.get")
    return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
  if (method === "settings.get") return { result: defaultSettings }
  if (method === "environments.list") return { result: { clouds: [] } }
  if (method === "attachments.stage") {
    const { path, name = path } = (payload as { source: { path?: string; name?: string } }).source
    return { result: { id: name, name, path: `/staged/${name}`, mime: "text/plain", kind: "file", bytes: 1 } }
  }
  return { error: { tag: "NotStubbed", message: method } }
})
vi.stubGlobal("hinacode", {
  rpc,
  onEvent: () => () => {},
  pathForFile: (file: File) => (runtime.kind === "web" || file.name === NO_PATH ? "" : `/home/me/${file.name}`),
  liquidGlass: false,
  runtime,
})

beforeEach(() => {
  runtime.kind = "desktop"
  rpc.mockClear()
})

const threadWith = (id: string, rest: Partial<Thread> = {}): Thread => ({
  id,
  projectId: "local",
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
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
  ...rest,
})

const open = async (thread: Thread, text = "") => {
  useThreads.getState().upsert(thread)
  useDrafts.getState().setText(thread.id, text)
  await render(
    <>
      <Composer thread={thread} />
      <Toaster />
    </>,
  )
  await page.getByRole("combobox", { name: "Message" }).click()
  await userEvent.keyboard("{End}")
}

interface Dropped {
  readonly folders?: ReadonlyArray<string>
  readonly files?: ReadonlyArray<string>
}

const drag = (type: "dragover" | "drop", { folders = [], files = [] }: Dropped) => {
  const transfer = new DataTransfer()
  for (const name of [...folders, ...files]) transfer.items.add(new File(["x"], name))
  const entry = vi.spyOn(DataTransferItem.prototype, "webkitGetAsEntry").mockImplementation(function (
    this: DataTransferItem,
  ) {
    return { isDirectory: folders.includes(this.getAsFile()?.name ?? "") } as FileSystemEntry
  })
  document
    .querySelector("[data-slot=composer-toolbar]")!
    .dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }))
  entry.mockRestore()
}

const draft = (id: string) => useDrafts.getState().byThreadId[id]
const staged = () => rpc.mock.calls.filter(([method]) => method === "attachments.stage").map(([, payload]) => payload)

const ELSEWHERE = "This folder is on this computer, but the thread runs on another machine."
const UNREADABLE = "Can't read this folder's path here. Type the path instead."

test("a dropped folder adds its path to the text and attaches nothing", async () => {
  await open(threadWith("one"), "look at")
  drag("dragover", { folders: ["my app"] })
  await expect.element(page.getByText("Drop files to attach, or folders to add their paths")).toBeVisible()
  drag("drop", { folders: ["my app"] })
  await expect.poll(() => draft("one")?.text).toBe("look at `/home/me/my app` ")
  await expect.element(page.getByText("Drop files to attach", { exact: false })).not.toBeInTheDocument()
  expect(staged()).toEqual([])
})

test("several folders and files in one drop become paths and attachments", async () => {
  await open(threadWith("mixed"))
  drag("drop", { folders: ["資料", 'it\'s "b"'], files: ["notes.txt"] })
  await expect.poll(() => draft("mixed")?.text).toBe('`/home/me/資料` `/home/me/it\'s "b"` ')
  await expect.poll(() => draft("mixed")?.attachments.length).toBe(1)
  expect(staged()).toEqual([{ threadId: "mixed", source: { path: "/home/me/notes.txt" } }])
})

test("files alone are attached and leave the text as it was", async () => {
  await open(threadWith("files"), "read these")
  drag("drop", { files: ["a.txt", "b.txt"] })
  await expect.poll(() => draft("files")?.attachments.length).toBe(2)
  expect(draft("files")?.text).toBe("read these")
})

test("a folder dropped while text is selected keeps that text", async () => {
  await open(threadWith("selected"), "keep me")
  await userEvent.keyboard("{Control>}a{/Control}")
  drag("drop", { folders: ["app"] })
  await expect.poll(() => draft("selected")?.text).toBe("keep me `/home/me/app` ")
})

test("a folder whose path cannot be read is reported, and the others are added", async () => {
  await open(threadWith("unreadable"))
  drag("drop", { folders: ["app", NO_PATH] })
  await expect.element(page.getByText(UNREADABLE)).toBeVisible()
  expect(draft("unreadable")?.text).toBe("`/home/me/app` ")
})

test("the web app says it cannot read a folder's path and still attaches the files", async () => {
  runtime.kind = "web"
  await open(threadWith("web"))
  drag("dragover", { folders: ["app"] })
  await expect.element(page.getByText("Drop files to attach", { exact: true })).toBeVisible()
  drag("drop", { folders: ["app"], files: ["notes.txt"] })
  await expect.element(page.getByText(UNREADABLE)).toBeVisible()
  await expect.poll(() => draft("web")?.attachments.length).toBe(1)
  expect(draft("web")?.text).toBe("")
})

const draftOnGitHub = { projectId: "on-github", worktreeId: null, status: "draft" } as const

test.each<[string, Partial<Thread>]>([
  ["a thread on another machine", { projectId: "remote" }],
  ["a new thread its project sends to the cloud", { ...draftOnGitHub, ownerProjectId: "cloud-owner" }],
])("%s refuses a folder of this computer", async (id, rest) => {
  await open(threadWith(id, rest), "hello")
  drag("dragover", { folders: ["app"] })
  await expect.element(page.getByText("Drop files to attach", { exact: true })).toBeVisible()
  drag("drop", { folders: ["app"] })
  await expect.element(page.getByText(ELSEWHERE)).toBeVisible()
  expect(draft(id)?.text).toBe("hello")
})

test("a new thread switched to a cloud sandbox refuses a folder, and takes it once it is back here", async () => {
  await open(threadWith("switched", draftOnGitHub))
  useDrafts.getState().setRunOn("switched", "cloud")
  drag("dragover", { folders: ["app"] })
  await expect.element(page.getByText("Drop files to attach", { exact: true })).toBeVisible()
  drag("drop", { folders: ["app"] })
  await expect.element(page.getByText(ELSEWHERE)).toBeVisible()

  useDrafts.getState().setRunOn("switched", "here")
  drag("dragover", { folders: ["app"] })
  await expect.element(page.getByText("Drop files to attach, or folders to add their paths")).toBeVisible()
  drag("drop", { folders: ["app"] })
  await expect.poll(() => draft("switched")?.text).toBe("`/home/me/app` ")
  await expect.element(page.getByText(ELSEWHERE)).not.toBeInTheDocument()
})

test("a new thread whose cloud sandbox is starting refuses a folder", async () => {
  const id = "starting"
  await open(threadWith(id, draftOnGitHub), "Fix login")
  useDrafts.getState().setRunOn(id, "cloud")
  const started = Promise.withResolvers<void>()
  const sent = useDrafts.getState().take(id)
  const placed = useDrafts.getState().place(id, sent, () => started.promise)
  drag("dragover", { folders: ["app"] })
  await expect.element(page.getByText("Drop files to attach", { exact: true })).toBeVisible()
  drag("drop", { folders: ["app"] })
  await expect.element(page.getByText(ELSEWHERE)).toBeVisible()
  expect(draft(id)?.text ?? "").toBe("")
  started.resolve()
  await placed
})

test("a new thread that may move to the cloud takes the folder and warns", async () => {
  await open(threadWith("may-move", { ...draftOnGitHub, ownerProjectId: "auto-owner" }))
  drag("drop", { folders: ["app"] })
  await expect.poll(() => draft("may-move")?.text).toBe("`/home/me/app` ")
  await expect
    .element(page.getByText("If memory is low, this thread starts in the cloud", { exact: false }))
    .toBeVisible()
})
