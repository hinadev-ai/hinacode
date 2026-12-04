import { afterEach, expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ProviderId } from "../../shared/agent.ts"
import type { MessagePart } from "../../shared/domain.ts"
import "../index.css"
import { useThreads } from "../stores/threads.ts"
import { MessagePartView, PartMessage, ToolGroup } from "./MessagePart.tsx"

const MOVE = "Move to background"

const command = (status: Extract<MessagePart, { type: "tool_call" }>["status"]): MessagePart => ({
  type: "tool_call",
  callId: "toolu-1",
  name: "Bash",
  input: { command: "pnpm dev" },
  status,
})

const renderCommand = (provider: ProviderId, part: MessagePart) => {
  useThreads.setState({ byId: { "thread-1": { provider } } } as never)
  return render(
    <PartMessage value={{ id: "message-1", threadId: "thread-1" }}>
      <MessagePartView part={part} />
    </PartMessage>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test("moves a running command of a Claude thread to the background", async () => {
  const rpc = vi.fn(() => Promise.resolve({ result: true }))
  vi.stubGlobal("hinacode", { rpc, onEvent: () => () => {} })
  await renderCommand("claude", command("running"))

  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish()
  }
  await page.getByRole("button", { name: MOVE }).click()

  await vi.waitFor(() =>
    expect(rpc).toHaveBeenCalledWith(
      "backgroundTasks.moveCommand",
      { threadId: "thread-1", callId: "toolu-1" },
      undefined,
    ),
  )
})

test("waits before offering the move, so quick commands stay quiet", async () => {
  vi.stubGlobal("hinacode", { rpc: vi.fn(), onEvent: () => () => {} })
  await renderCommand("claude", command("running"))
  await expect.element(page.getByRole("button", { name: MOVE })).not.toBeInTheDocument()
})

test("puts the description before the command", async () => {
  await renderCommand("codex", {
    type: "tool_call",
    callId: "toolu-2",
    name: "Bash",
    input: { command: "pnpm build", description: "Build for production" },
    status: "done",
  })
  const row = await page.getByRole("button", { name: /Build for production/ }).element()
  expect(row.textContent).toMatch(/Build for production.*pnpm build/)
})

test("names HinaCode's own tools instead of showing the raw id", async () => {
  await renderCommand("claude", {
    type: "tool_call",
    callId: "toolu-3",
    name: "mcp__hinacode__link_pull_request",
    input: { url: "https://github.com/hinadev-ai/hinacode/pull/1" },
    status: "error",
  })
  const row = await page.getByRole("button", { name: /Link pull request/ }).element()
  expect(row.textContent).toContain("https://github.com/hinadev-ai/hinacode/pull/1")
  expect(row.textContent).not.toContain("mcp__")
})

test("offers no move once the command finished", async () => {
  await renderCommand("claude", command("done"))
  await expect.element(page.getByRole("button", { name: MOVE })).not.toBeInTheDocument()
})

test("offers no move for an agent that cannot do it", async () => {
  await renderCommand("codex", command("running"))
  await expect.element(page.getByRole("button", { name: MOVE })).not.toBeInTheDocument()
})

const thinking = { type: "reasoning", text: "Check the login handler first." } as const
const read = (callId: string, status: "running" | "done" | "error" = "done") =>
  ({ type: "tool_call", callId, name: "Read", input: { file_path: `${callId}.ts` }, status }) as const

test("keeps the thinking next to a lone tool call", async () => {
  await render(<ToolGroup messageId="m" index={0} parts={[thinking, read("1")]} />)
  await expect.element(page.getByRole("button", { name: /Thinking/ })).toBeVisible()
  await expect.element(page.getByRole("button", { name: /Read/ })).toBeVisible()
})

test("shows the thinking inside an opened tool group", async () => {
  await render(<ToolGroup messageId="m" index={0} parts={[thinking, read("1"), read("2")]} />)
  await page.getByRole("button", { name: /Read 2 files/ }).click()
  await expect.element(page.getByRole("button", { name: /Thinking/ })).toBeVisible()
})

test("captions a working group with what runs now, in the present tense", async () => {
  const parts = [read("1"), read("2", "running")]
  const { rerender } = await render(<ToolGroup messageId="m" index={0} parts={parts} />)
  await expect.element(page.getByRole("button", { name: /^Reading 2\.ts/ })).toBeVisible()

  await rerender(<ToolGroup messageId="m" index={0} parts={[read("1"), read("2")]} />)
  await expect.element(page.getByRole("button", { name: /^Read 2 files/ })).toBeVisible()
})

test("says a call failed in words, not only with an icon", async () => {
  await renderCommand("claude", read("missing", "error"))
  const row = await page.getByRole("button", { name: /Read/ }).element()
  expect(row.textContent).toMatch(/Read.*missing\.ts.*Failed/)
})

test("keeps a file edit as receding as every other tool row", async () => {
  await renderCommand("claude", {
    type: "tool_call",
    callId: "e",
    name: "Edit",
    input: { file_path: "a.ts" },
    status: "done",
  })
  const label = page.getByText("Edited", { exact: true })
  await label.unhover()
  const name = label.element()
  const muted = document.createElement("span")
  muted.className = "text-receding-foreground"
  document.body.append(muted)
  expect(getComputedStyle(name).color).toBe(getComputedStyle(muted).color)
  muted.remove()
})

test("shows a TodoWrite call as a checklist, not its raw JSON", async () => {
  await renderCommand("claude", {
    type: "tool_call",
    callId: "todo",
    name: "TodoWrite",
    input: {
      todos: [
        { content: "Find the handler", status: "completed", activeForm: "Finding" },
        { content: "Open a pull request", status: "in_progress", activeForm: "Opening" },
      ],
    },
    output: "Todos have been modified successfully.",
    status: "done",
  })
  const row = page.getByRole("button", { name: /Updated the plan/ })
  await expect.poll(() => row.element().textContent).toContain("1 of 2 done")
  await row.click()
  await expect.element(page.getByText("Open a pull request")).toBeVisible()
  expect(document.body.textContent).not.toContain("activeForm")
  expect(document.body.textContent).not.toContain("modified successfully")
})

test("points to the provider's docs when no login command is known", async () => {
  await renderCommand("claude", {
    type: "signed_out",
    message: "Failed to authenticate. API Error: 403 OpenCode Go: An active OpenCode Go subscription is required",
  })

  await expect.element(page.getByText(/documentation/)).toBeVisible()
  expect(page.getByRole("button", { name: "Copy command" }).query()).toBeNull()
})
