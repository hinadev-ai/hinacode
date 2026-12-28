import { expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import { type Changes, defaultClientSettings, type Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { useChanges } from "../../stores/changes.ts"
import { useUi } from "../../stores/ui.ts"
import { ChangesView } from "./ChangesView.tsx"

const languages = Promise.withResolvers<void>()

vi.mock("@pierre/diffs", async (importOriginal) => {
  const original = await importOriginal<typeof import("@pierre/diffs")>()
  const getSharedHighlighter: typeof original.getSharedHighlighter = async (options) => {
    await languages.promise
    return original.getSharedHighlighter(options)
  }
  return { ...original, getSharedHighlighter }
})

const thread: Thread = {
  id: "t-1",
  projectId: "p-1",
  worktreeId: null,
  title: "Add a discount",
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
}

const LINES = 50
const paths = Array.from({ length: 5 }, (_, index) => `file${index}.rs`)
const changes: Changes = {
  files: paths.map((path) => ({ path, status: "added" })),
  patch: paths
    .map(
      (path) =>
        `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${LINES} @@\n${Array.from({ length: LINES }, (_, line) => `+let value${line} = ${line};\n`).join("")}`,
    )
    .join(""),
}

const bridge: HinacodeBridge = {
  rpc: async (method) => {
    if (method === "threads.changes") return { result: changes }
    if (method === "projects.list") return { result: [] }
    if (method === "clientSettings.get") return { result: defaultClientSettings }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "web" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

test("a revealed file stays at the top while the diffs above it are still loading", async () => {
  useUi.getState().setChangesScope(thread.id, "worktree")
  useChanges.getState().reveal(thread.id, "file3.rs")
  await render(
    <div className="flex h-96 w-96 flex-col">
      <ChangesView thread={thread} />
    </div>,
  )
  const row = page.getByRole("button", { name: /file3\.rs/ })
  await expect.element(row).toHaveFocus()
  languages.resolve()
  await expect.poll(() => document.querySelectorAll("diffs-container").length).toBe(paths.length)

  const panelTop = row.element().closest(".overflow-y-auto")!.getBoundingClientRect().top
  await expect.poll(() => Math.round(row.element().getBoundingClientRect().top - panelTop)).toBe(8)

  await page.getByRole("button", { name: /file0\.rs/ }).click()
  await expect.poll(() => Math.round(row.element().getBoundingClientRect().top - panelTop)).not.toBe(8)
})
