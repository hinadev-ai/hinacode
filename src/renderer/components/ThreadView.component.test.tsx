import { Schema } from "effect"
import { expect, test, vi } from "vitest"
import { page, userEvent } from "vitest/browser"
import { render } from "vitest-browser-react"
import { type HinacodeBridge, RpcMethods } from "../../shared/contract.ts"
import { defaultClientSettings, Thread } from "../../shared/domain.ts"
import "../index.css"
import { useMessages } from "../stores/messages.ts"
import { selectOpenableThread, useThreads } from "../stores/threads.ts"
import { PendingRequests, ThreadView } from "./ThreadView.tsx"
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover.tsx"

const archived: Thread = {
  id: "t-archived",
  projectId: "p-1",
  worktreeId: null,
  title: "Summarize the README",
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
  status: "archived",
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

const settled: Thread = { ...archived, id: "t-settled", status: "idle", settledAt: "2026-11-02T00:00:00.000Z" }

const calls: Array<{ method: string; payload: unknown }> = []

const bridge: HinacodeBridge = {
  rpc: async (method, payload) => {
    calls.push({ method, payload })
    if (method === "clientSettings.get")
      return { result: Schema.encodeSync(RpcMethods["clientSettings.get"].response)(defaultClientSettings) }
    if (method === "threads.transcript")
      return { result: { messages: [], approvals: [], questions: [], secretRequests: [], seq: 0 } }
    if (method === "threads.unarchive") return { result: Schema.encodeSync(Thread)({ ...archived, status: "idle" }) }
    if (method === "threads.unsettle") return { result: Schema.encodeSync(Thread)({ ...settled, settledAt: null }) }
    return { error: { tag: "NotStubbed", message: method } }
  },
  onEvent: () => () => {},
  pathForFile: () => "",
  liquidGlass: false,
  runtime: { kind: "desktop" },
}
Object.defineProperty(window, "hinacode", { value: bridge })

function OpenThread({ id }: { id: string }) {
  const thread = useThreads(selectOpenableThread(id))
  return <div className="flex h-[720px] w-[960px]">{thread && <ThreadView thread={thread} />}</div>
}

test.each([
  { thread: archived, badge: "Archived", reopen: "threads.unarchive" },
  { thread: settled, badge: "Settled", reopen: "threads.unsettle" },
])(
  "a $badge thread says so, warns that sending reopens it, and reopens from the view",
  async ({ thread, badge, reopen }) => {
    useThreads.getState().upsert(thread)
    await render(<OpenThread id={thread.id} />)

    await expect.element(page.getByRole("banner").getByText(badge, { exact: true })).toBeVisible()
    await expect.element(page.getByText("Sending a message reopens this thread.")).toBeVisible()

    await page.getByRole("button", { name: "Reopen", exact: true }).click()

    expect(calls).toContainEqual({ method: reopen, payload: { threadId: thread.id } })
    await expect.element(page.getByRole("banner").getByText(badge, { exact: true })).not.toBeInTheDocument()
    await expect.element(page.getByRole("button", { name: "Reopen", exact: true })).not.toBeInTheDocument()
  },
)

test("renaming from the header keeps the field focused after another popup has closed", async () => {
  const idle: Thread = { ...archived, id: "t-idle", status: "idle", title: "Fix the flaky test" }
  useThreads.getState().upsert(idle)
  await render(
    <>
      <Popover>
        <PopoverTrigger>Machine resources</PopoverTrigger>
        <PopoverContent>Last 10 minutes</PopoverContent>
      </Popover>
      <OpenThread id={idle.id} />
    </>,
  )
  await page.getByRole("button", { name: "Machine resources" }).click()
  await expect.element(page.getByText("Last 10 minutes")).toBeVisible()
  await userEvent.keyboard("{Escape}")
  await expect.element(page.getByText("Last 10 minutes")).not.toBeInTheDocument()

  await page.getByRole("button", { name: `Actions for ${idle.title}` }).click()
  await page.getByRole("menuitem", { name: "Rename" }).click()

  const field = page.getByRole("textbox", { name: `New name for ${idle.title}` })
  await expect.element(field).toHaveFocus()
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument()
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  await expect.element(field, { timeout: 0 }).toHaveFocus()
})

test("a double click on Allow answers one request, not the one that takes its place", async () => {
  const request = (id: string) => ({ id, kind: "command", title: id, detail: id }) as const
  const show = (...ids: ReadonlyArray<string>) =>
    useMessages.setState({
      byThread: {
        [archived.id]: {
          status: "ready",
          messages: [],
          approvals: ids.map(request),
          questions: [],
          secretRequests: [],
        },
      },
    } as never)
  const answered = () =>
    calls.flatMap(({ method, payload }) =>
      method === "approvals.respond" ? [(payload as { requestId: string }).requestId] : [],
    )
  const clock = vi.spyOn(performance, "now").mockReturnValue(0)
  show("install")
  await render(<PendingRequests thread={archived} />)
  const allow = page.getByRole("button", { name: "Allow", exact: true })
  clock.mockReturnValue(1000)
  await allow.click()
  await vi.waitFor(() => expect(answered()).toStrictEqual(["install"]))

  show("edit-env")
  await expect.element(page.getByRole("heading", { level: 2 })).toBeVisible()
  await vi.waitFor(() => expect(document.querySelector("section pre")?.textContent).toBe("edit-env"))
  await allow.click()
  expect(answered()).toStrictEqual(["install"])

  clock.mockReturnValue(2000)
  await allow.click()
  await vi.waitFor(() => expect(answered()).toStrictEqual(["install", "edit-env"]))
  clock.mockRestore()
})
