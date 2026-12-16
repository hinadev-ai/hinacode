import { Schema } from "effect"
import { expect, test } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, type Thread } from "../../shared/domain.ts"
import "../index.css"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { ThreadView } from "./ThreadView.tsx"
import { ThreadInOtherWindow, ThreadWindowButton } from "./ThreadWindowControls.tsx"

const started: Thread = {
  id: "t-started",
  projectId: "p-1",
  worktreeId: null,
  title: "Port the parser",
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

const unsent: Thread = { ...started, id: "t-unsent", title: "Not sent yet", status: "draft" }

const calls: Array<{ method: string; payload: unknown }> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "threads.transcript")
      return { result: { messages: [], approvals: [], questions: [], secretRequests: [], seq: 0 } }
    if (method === "windows.openThread" || method === "windows.closeThread") return { result: undefined }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

const windowCalls = () => calls.filter(({ method }) => method.startsWith("windows."))

function OpenThread({ id }: { id: string }) {
  const thread = useThreads(selectOpenableThread(id))
  return (
    <div className="flex h-[720px] w-[960px]">
      {thread && <ThreadView thread={thread} actions={<ThreadWindowButton thread={thread} />} />}
    </div>
  )
}

test("the thread menu and the header button open a started thread in its own window", async () => {
  calls.length = 0
  useThreads.getState().upsert(started)
  await render(<OpenThread id={started.id} />)

  await page.getByRole("button", { name: `Actions for ${started.title}` }).click()
  await page.getByRole("menuitem", { name: "Open in new window" }).click()
  await page.getByRole("button", { name: "Open in new window" }).click()

  await expect
    .poll(windowCalls)
    .toStrictEqual([
      { method: "windows.openThread", payload: { threadId: started.id } },
      { method: "windows.openThread", payload: { threadId: started.id } },
    ])
})

test("a thread that was never sent has no window to open", async () => {
  await render(
    <>
      <ThreadWindowButton thread={unsent} />
      <ThreadWindowButton thread={started} />
    </>,
  )

  await expect.element(page.getByRole("button", { name: "Open in new window" })).toBeVisible()
  expect(page.getByRole("button", { name: "Open in new window" }).elements()).toHaveLength(1)
})

test("the main window can bring a thread's window forward or move the thread back", async () => {
  calls.length = 0
  await render(<ThreadInOtherWindow threadId={started.id} />)

  await page.getByRole("button", { name: "Show window" }).click()
  await page.getByRole("button", { name: "Move back here" }).click()

  await expect
    .poll(windowCalls)
    .toStrictEqual([
      { method: "windows.openThread", payload: { threadId: started.id } },
      { method: "windows.closeThread", payload: { threadId: started.id } },
    ])
})
