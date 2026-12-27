import { Schema } from "effect"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import type { Project, Thread } from "../../shared/domain.ts"
import { peerMessageFrame, peerMessageId } from "../../shared/peerMessage.ts"
import "../index.css"
import { QueueBar } from "./QueueBar.tsx"

const at = "2026-11-01T00:00:00.000Z"

const project = (id: string, name: string, peerMessages: boolean): Project => ({
  id,
  name,
  rootPath: `/projects/${id}`,
  setupScript: null,
  createdAt: at,
  updatedAt: at,
  linearReview: false,
  kind: "bot",
  actions: [],
  folderIds: [],
  peerMessages,
})

const bridge = {
  rpc: async (method: string) =>
    method === "projects.list"
      ? {
          result: Schema.encodeSync(RpcMethods["projects.list"].response)([
            project("shop", "Storefront", false),
            project("pay", "Payments API", true),
          ]),
        }
      : { result: undefined },
  onPush: () => () => {},
} as unknown as HinacodeBridge

const id = peerMessageId("shop", "1")
const text = peerMessageFrame({
  id,
  fromProject: "Storefront",
  fromProjectId: "shop",
  body: "Which header holds the signature?",
  answers: null,
})

const thread: Thread = {
  id: "t-1",
  projectId: "pay",
  worktreeId: null,
  title: "Payments API",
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
  status: "awaiting_approval",
  usageLimit: null,
  turnEndedAt: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  queue: [{ id, text, attachments: [], steer: true }],
  scheduled: [],
  createdBy: "user",
  createdAt: at,
  updatedAt: at,
}

test("a held project message keeps its text in view beside why it waits", async () => {
  Object.assign(window, { hinacode: bridge })
  await render(
    <div style={{ width: 440 }}>
      <QueueBar thread={thread} onEdit={() => {}} onError={() => {}} />
    </div>,
  )
  await expect.element(page.getByText(/^held/)).toBeVisible()
  await expect.element(page.getByText("Steers once you answer the approval")).not.toBeInTheDocument()
  const summary = page.getByText("From Storefront: Which header holds the signature?").element()
  const note = page.getByText(/^held/).element()
  const remove = page.getByRole("button", { name: "Remove from the queue" }).element()
  expect(summary.getBoundingClientRect().width).toBeGreaterThan(120)
  expect(note.getBoundingClientRect().right).toBeLessThanOrEqual(remove.getBoundingClientRect().left)
  await expect.element(page.getByRole("button", { name: /Edit|Steer/ })).not.toBeInTheDocument()
})

test("Send now keeps the id of the queued message, so an agent's words stay its own", async () => {
  const calls: Array<{ readonly method: string; readonly payload: unknown }> = []
  const queued = { id: "from-an-agent", text: "Update the changelog", attachments: [] }
  Object.assign(window, {
    hinacode: {
      ...bridge,
      rpc: async (method: string, payload: unknown) => {
        if (method.startsWith("threads.")) calls.push({ method, payload })
        return { result: method === "threads.unqueue" ? queued : method === "projects.list" ? [] : undefined }
      },
    },
  })
  await render(
    <QueueBar thread={{ ...thread, status: "idle", queue: [queued] }} onEdit={() => {}} onError={() => {}} />,
  )
  await page.getByRole("button", { name: "Send now" }).click()
  await expect.poll(() => calls).toHaveLength(2)
  expect(calls[1]).toEqual({
    method: "threads.steer",
    payload: { threadId: "t-1", text: "Update the changelog", attachments: [], queuedId: "from-an-agent" },
  })
})
