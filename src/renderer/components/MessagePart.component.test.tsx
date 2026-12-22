import { act } from "react"
import { domMax, LazyMotion } from "motion/react"
import { afterEach, expect, test, vi } from "vitest"
import { page } from "vitest/browser"
import { render } from "vitest-browser-react"
import type { ProviderId } from "../../shared/agent.ts"
import type { MessagePart } from "../../shared/domain.ts"
import "../index.css"
import { LABEL_HOLD_MS } from "../lib/useSteadyActivity.ts"
import { useThreads } from "../stores/threads.ts"
import { ActivityGroup, MessagePartView, PartMessage } from "./MessagePart.tsx"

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
  vi.useRealTimers()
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
  ({ type: "tool_call", callId, name: "Read", input: { file_path: `/repo/${callId}.ts` }, status }) as const
const indexed = <T,>(items: ReadonlyArray<T>) => items.map((part, index) => ({ part, index }))

test("folds a lone read with thinking behind its named file summary", async () => {
  await render(<ActivityGroup messageId="m" parts={indexed([thinking, read("1")])} />)
  await page.getByRole("button", { name: /^Read 1\.ts$/ }).click()
  await expect.element(page.getByRole("button", { name: /Thinking/ })).toBeVisible()
  await expect.element(page.getByText("/repo/1.ts")).toBeVisible()
  await expect.element(page.getByRole("button", { name: /Read \/repo\/1\.ts/ })).not.toBeInTheDocument()
})

test("renders a lone non-error Read or Edit without a collapsible trigger", async () => {
  const edit = {
    type: "tool_call",
    callId: "e1",
    name: "Edit",
    input: { file_path: "/repo/app.ts" },
    status: "done",
  } as const
  await render(
    <>
      <ActivityGroup messageId="m" parts={indexed([read("1")])} />
      <ActivityGroup messageId="m" parts={indexed([edit])} />
    </>,
  )
  await expect.element(page.getByText("1.ts")).toBeVisible()
  await expect.element(page.getByText("app.ts")).toBeVisible()
  await expect.element(page.getByRole("button", { name: /Read 1\.ts/ })).not.toBeInTheDocument()
  await expect.element(page.getByRole("button", { name: /Edited app\.ts/ })).not.toBeInTheDocument()
})

test("shows the thinking inside an opened multi-file activity group", async () => {
  await render(<ActivityGroup messageId="m" parts={indexed([thinking, read("1"), read("2")])} />)
  await page.getByRole("button", { name: /Read 2 files/ }).click()
  await expect.element(page.getByRole("button", { name: /Thinking/ })).toBeVisible()
})

test("captions a working group with what runs now and settles to its summary once done", async () => {
  const parts = indexed([read("1"), read("2", "running")])
  const { rerender } = await render(<ActivityGroup messageId="m" parts={parts} streaming trailing />)
  await expect.element(page.getByRole("button", { name: /^Reading 2\.ts/ })).toBeVisible()

  await rerender(<ActivityGroup messageId="m" parts={indexed([read("1"), read("2")])} />)
  await expect.element(page.getByRole("button", { name: /^Read 2 files/ })).toBeVisible()
})

test("holds the label through quick commands instead of flicking back to Thinking", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] })
  vi.advanceTimersByTime(LABEL_HOLD_MS)
  const group = (...calls: ReadonlyArray<MessagePart & { type: "tool_call" }>) => (
    <ActivityGroup messageId="m" parts={indexed([thinking, ...calls])} streaming trailing />
  )
  const label = () => document.querySelector("[data-text]")?.textContent
  const { rerender } = await render(group())
  expect(label()).toBe("Thinking")

  await rerender(group(read("1", "running")))
  await act(() => vi.advanceTimersByTime(0))
  expect(label()).toBe("Reading 1.ts")
  await rerender(group(read("1")))
  expect(label()).toBe("Reading 1.ts")
  await rerender(group(read("1"), read("2", "running")))
  await rerender(group(read("1"), read("2"), read("3", "running")))
  await act(() => vi.advanceTimersByTime(LABEL_HOLD_MS - 1))
  expect(label()).toBe("Reading 1.ts")
  await act(() => vi.advanceTimersByTime(1))
  expect(label()).toBe("Reading 3.ts")

  await rerender(group(read("1"), read("2"), read("3")))
  await act(() => vi.advanceTimersByTime(LABEL_HOLD_MS))
  expect(label()).toBe("Thinking")
})

test("leaves one label once the old one has faded out", async () => {
  const labels = () => [...document.querySelectorAll("[data-text]")].map((node) => node.textContent)
  const group = (...calls: ReadonlyArray<MessagePart & { type: "tool_call" }>) => (
    <LazyMotion features={domMax}>
      <ActivityGroup messageId="m" parts={indexed([thinking, ...calls])} streaming trailing />
    </LazyMotion>
  )
  const { rerender } = await render(group())
  await rerender(group(read("1", "running")))
  await vi.waitFor(() => expect(labels()).toStrictEqual(["Thinking", "Reading 1.ts"]), { timeout: 3000, interval: 10 })
  await vi.waitFor(() => expect(labels()).toStrictEqual(["Reading 1.ts"]))
})

test("drops a held label at once when the turn waits on you or ends", async () => {
  const parts = indexed([read("1"), read("2", "running")])
  const { rerender } = await render(<ActivityGroup messageId="m" parts={parts} streaming trailing />)
  const next = indexed([read("1"), read("2"), read("3", "running")])
  await rerender(<ActivityGroup messageId="m" parts={next} streaming trailing />)
  expect(document.querySelector("[data-text]")?.textContent).toBe("Reading 2.ts")
  await rerender(<ActivityGroup messageId="m" parts={next} streaming trailing waitingOnUser />)
  expect(document.querySelector("[data-slot=activity-group]")?.textContent).toBe("Waiting for you")
  await rerender(<ActivityGroup messageId="m" parts={parts} streaming trailing />)
  await rerender(<ActivityGroup messageId="m" parts={next} streaming trailing />)
  await rerender(<ActivityGroup messageId="m" parts={indexed([read("1"), read("2")])} />)
  expect(document.querySelector("[data-slot=activity-group]")?.textContent).toBe("Read 2 files")
})

test("keeps the shimmer in step when the row is rebuilt", async () => {
  const shimmer = () =>
    document.getAnimations().find((animation) => (animation as CSSAnimation).animationName === "text-shimmer")
  const { rerender } = await render(
    <ActivityGroup messageId="m" parts={indexed([read("1", "running")])} streaming trailing />,
  )
  const first = shimmer()
  expect(first?.startTime).toBe(0)
  expect(getComputedStyle(document.querySelector("[data-text]")!, "::before").content).toContain("Reading 1.ts")
  await rerender(<ActivityGroup messageId="m" parts={indexed([read("1", "running"), read("2")])} streaming trailing />)
  expect(shimmer()).not.toBe(first)
  expect(shimmer()?.startTime).toBe(0)
})

test("says a call failed in words, not only with an icon", async () => {
  await renderCommand("claude", read("missing", "error"))
  const row = await page.getByRole("button", { name: /Read/ }).element()
  expect(row.textContent).toMatch(/Read.*missing\.ts.*Failed/)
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
