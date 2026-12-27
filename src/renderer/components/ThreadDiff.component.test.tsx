import { expect, test } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../shared/contract.ts"
import { type Changes, defaultClientSettings, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { useChanges } from "../stores/changes.ts"
import { useDrafts } from "../stores/drafts.ts"
import { ThreadDiff } from "./ThreadDiff.tsx"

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

const patchTo = (line: string) => `diff --git a/cart.ts b/cart.ts
--- a/cart.ts
+++ b/cart.ts
@@ -1,2 +1,2 @@
-let sum = 0
+${line}
 return sum
`

const file: Changes["files"][number] = { path: "cart.ts", status: "modified" }
let changes: Changes = { files: [file], patch: patchTo("const sum = 1") }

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

test("a comment being typed survives refreshes that change its file and drop it from the diff", async () => {
  await render(<ThreadDiff thread={thread} fitsSplit={false} />)
  const row = page.getByRole("button", { name: /cart\.ts Lines added/ })
  await expect.element(row).toHaveAttribute("aria-expanded", "true")
  useChanges.getState().openCommentForm(thread.id, "turn", {
    id: "form-1",
    target: { kind: "new", side: "LEFT", startLine: 1, endLine: 1 },
    held: { file, patch: changes.patch },
  })
  const box = page.getByRole("textbox", { name: "Comment on cart.ts:1 (removed)" })
  await box.fill("keep this")
  const refresh = page.getByRole("button", { name: "Refresh diff" })

  changes = { files: [file], patch: patchTo("const sum = 2") }
  await refresh.click()
  await expect.element(page.getByText("This file changed while you were writing.", { exact: false })).toBeVisible()
  await expect.element(box).toHaveValue("keep this")

  changes = { files: [], patch: "" }
  await refresh.click()
  await expect.element(page.getByText("+0")).toBeVisible()
  await expect.element(box).toHaveValue("keep this")

  await box.click()
  await userEvent.keyboard("{Control>}{Enter}{/Control}")
  await expect.element(page.getByText("No changes.")).toBeVisible()
  expect(useDrafts.getState().byThreadId[thread.id]?.comments).toMatchObject([
    { path: "cart.ts", side: "LEFT", startLine: 1, endLine: 1, code: "let sum = 0", body: "keep this" },
  ])
})

const gutterButton = async (text: string) => {
  await page.getByText(text).hover()
  const button = () =>
    document.querySelector("diffs-container")?.shadowRoot?.querySelector<HTMLElement>("[data-utility-button]")
  await expect.poll(button).toBeTruthy()
  return button()!
}

test("opening another comment in a file keeps and focuses the box with unsaved text", async () => {
  const editor = { ...thread, id: "t-2" }
  changes = { files: [file], patch: patchTo("const sum = 1") }
  const { addComment } = useDrafts.getState()
  addComment(editor.id, { id: "c-1", path: "cart.ts", startLine: 2, endLine: 2, code: "return sum", body: "why" })
  await render(<ThreadDiff thread={editor} fitsSplit={false} />)

  await userEvent.click(await gutterButton("const sum = 1"))
  const added = page.getByRole("textbox", { name: "Comment on cart.ts:1" })
  await expect.element(added).toHaveFocus()
  await added.fill("a new thought")
  await page.getByRole("button", { name: "Edit comment" }).click()
  await expect.element(added).toHaveValue("a new thought")
  await expect.element(added).toHaveFocus()

  await page.getByRole("button", { name: "Cancel" }).click()
  await page.getByRole("button", { name: "Edit comment" }).click()
  const edited = page.getByRole("textbox", { name: "Comment on cart.ts:2" })
  await expect.element(edited).toHaveFocus()
  await edited.fill("why here")
  await userEvent.click(await gutterButton("const sum = 1"))
  await expect.element(edited).toHaveValue("why here")
  await expect.element(edited).toHaveFocus()
})

test("a box moved to other lines after coming back to the thread takes focus", async () => {
  const moved = { ...thread, id: "t-3" }
  changes = { files: [file], patch: patchTo("const sum = 1") }
  useChanges.getState().openCommentForm(moved.id, "turn", {
    id: "form-3",
    target: { kind: "new", side: "RIGHT", startLine: 1, endLine: 1 },
    held: { file, patch: changes.patch },
  })
  useChanges.getState().typeComment("form-3", "keep this")
  await render(<ThreadDiff thread={moved} fitsSplit={false} />)
  await expect.element(page.getByRole("textbox", { name: "Comment on cart.ts:1" })).not.toHaveFocus()

  await userEvent.dragAndDrop(await gutterButton("const sum = 1"), page.getByText("return sum"))
  const box = page.getByRole("textbox", { name: "Comment on cart.ts:1-2" })
  await expect.element(box).toHaveValue("keep this")
  await expect.element(box).toHaveFocus()
})
