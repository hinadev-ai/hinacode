import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { HinacodeBridge } from "../../../shared/contract.ts"
import type { Project, Thread } from "../../../shared/domain.ts"
import "../../index.css"
import { BotView } from "./BotView.tsx"

const home = "/data/bots/p-bot"

const project: Project = {
  id: "p-bot",
  name: "Scout",
  rootPath: home,
  setupScript: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  linearReview: false,
  kind: "bot",
  actions: [],
}

const files = new Map([
  ["MEMORY.md", "# Memory\n\n- 2026-12-01: Open pull requests as drafts.\n"],
  ["SOUL.md", "# Scout\n\nKeeps the web repository green.\n"],
])
const writes: Array<unknown> = []
let refuseWrites = false

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    if (method === "projects.list") return { result: [project] }
    if (method === "bots.items") return { result: [] }
    if (method === "fs.watch") return { result: null }
    if (method === "fs.read") {
      const { path } = payload as { path: string }
      return { result: { content: files.get(path) ?? "", truncated: false, binary: false } }
    }
    if (method === "fs.write") {
      writes.push(payload)
      if (refuseWrites) return { error: { tag: "FsWriteConflict", message: "changed on disk" } }
      const { path, content } = payload as { path: string; content: string }
      files.set(path, content)
      return { result: null }
    }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => undefined,
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const thread: Thread = {
  id: "t-bot",
  projectId: "p-bot",
  worktreeId: null,
  title: "chat",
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
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
}

test("saving an edit writes over the text the edit started from", async () => {
  writes.length = 0
  refuseWrites = false
  await render(<BotView thread={thread} />)
  await expect.element(page.getByText("2026-12-01: Open pull requests as drafts.")).toBeVisible()

  await page.getByRole("button", { name: "Edit MEMORY.md" }).click()
  const editor = page.getByRole("textbox", { name: "Contents of MEMORY.md" })
  await expect.element(editor).toHaveFocus()
  await editor.fill("# Memory\n\n- 2026-12-18: Squash merge.\n")
  await page.getByRole("button", { name: "Save" }).click()

  await expect.element(page.getByText("2026-12-18: Squash merge.")).toBeVisible()
  expect(writes).toEqual([
    {
      root: home,
      path: "MEMORY.md",
      content: "# Memory\n\n- 2026-12-18: Squash merge.\n",
      expected: "# Memory\n\n- 2026-12-01: Open pull requests as drafts.\n",
    },
  ])
  await expect.element(page.getByRole("button", { name: "Edit MEMORY.md" })).toHaveFocus()
})

test("a save refused because the bot changed the file keeps the owner's text", async () => {
  writes.length = 0
  refuseWrites = true
  await render(<BotView thread={thread} />)
  await expect.element(page.getByText("Keeps the web repository green.")).toBeVisible()

  await page.getByRole("button", { name: "Edit SOUL.md" }).click()
  const editor = page.getByRole("textbox", { name: "Contents of SOUL.md" })
  await editor.fill("# Scout\n\nReviews pull requests.\n")
  await page.getByRole("button", { name: "Save" }).click()

  await expect
    .element(page.getByText("The bot changed SOUL.md while you were editing. Your text is still here."))
    .toBeVisible()
  await expect.element(editor).toHaveValue("# Scout\n\nReviews pull requests.\n")
  expect(writes).toHaveLength(1)
})
