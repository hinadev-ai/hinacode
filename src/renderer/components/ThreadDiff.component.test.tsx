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
