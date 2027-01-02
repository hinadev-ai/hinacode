import { describe, expect, test } from "vitest"
import type { ApprovalRequest } from "../../../shared/agent.ts"
import type { MessagePart, Thread, ToolCallStatus, Worktree } from "../../../shared/domain.ts"
import { HERE, renderThread } from "./threadViews.ts"

const AT = "2026-12-01T00:00:00.000Z"
const WORKTREE = "/work/app-fix"

const thread: Thread = {
  id: "t1",
  projectId: "p1",
  worktreeId: "w1",
  title: "Fix the checkout",
  provider: "claude",
  model: "m",
  effort: null,
  fastMode: false,
  accessMode: "supervised",
  accountId: null,
  providerSessionId: null,
  forkedFrom: null,
  sideOf: null,
  parentId: null,
  status: "idle",
  usageLimit: null,
  sortIndex: 0,
  pinnedAt: null,
  snoozedUntil: null,
  settledAt: null,
  turnEndedAt: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: AT,
  updatedAt: AT,
}

const worktree: Worktree = {
  id: "w1",
  projectId: "p1",
  path: WORKTREE,
  branch: "fix",
  baseRef: "main",
  status: "ready",
  setupLog: "",
  createdAt: AT,
}

let calls = 0
const tool = (name: string, status: ToolCallStatus = "done", callId = `call-${calls++}`): MessagePart => ({
  type: "tool_call",
  callId,
  name,
  input: {},
  status,
})
const edit = (path: string): MessagePart => ({ type: "file_change", path, diff: "" })
const text = (value: string): MessagePart => ({ type: "text", text: value })

const read = (
  parts: ReadonlyArray<MessagePart>,
  options: { approvals?: ReadonlyArray<ApprovalRequest>; worktree?: Worktree | null; thread?: Thread } = {},
) =>
  renderThread({
    thread: options.thread ?? thread,
    place: HERE,
    transcript: {
      messages: [
        {
          id: "m1",
          threadId: "t1",
          role: "assistant",
          parts,
          createdAt: AT,
          completedAt: AT,
          usage: null,
          forkPoint: null,
        },
      ],
      approvals: options.approvals ?? [],
      questions: [],
      secretRequests: [],
      seq: 0,
    },
    worktree: options.worktree === undefined ? worktree : options.worktree,
    project: { kind: "folder", rootPath: "/work/app" },
    pullRequestUrls: [],
    limit: undefined,
  })

const body = (...input: Parameters<typeof read>) => read(...input).split(`## assistant (${AT})\n`)[1]

describe("tool calls in a thread's text", () => {
  test("a single call has no count", () => {
    expect(body([tool("Bash")])).toBe("[tools: Bash]")
    expect(body([tool("Bash", "error")])).toBe("[tools: Bash (error)]")
  })

  test("a long run is one line", () => {
    expect(body(Array.from({ length: 150 }, () => tool("Bash")))).toBe("[tools: Bash x150]")
  })

  test("text between runs stays in place, word for word", () => {
    expect(
      body([
        tool("Bash"),
        tool("Bash"),
        tool("Bash"),
        text("Tracing which path\n\nasked git."),
        tool("Bash"),
        tool("Edit"),
        edit(`${WORKTREE}/src/Worktrees.ts`),
        tool("Edit"),
        edit(`${WORKTREE}/src/Worktrees.ts`),
        tool("Bash", "error"),
        tool("mcp__hinacode__link_pull_request"),
        text("Done."),
        text("Really."),
      ]),
    ).toBe(
      [
        "[tools: Bash x3]",
        "Tracing which path\n\nasked git.",
        "[tools: Bash x2 (1 error), Edit x2, link_pull_request]",
        "[edited src/Worktrees.ts x2]",
        "Done.",
        "Really.",
      ].join("\n"),
    )
  })

  test("reasoning and blank text do not split a run", () => {
    expect(body([tool("Bash"), { type: "reasoning", text: "hm" }, tool("Read"), text("\n"), tool("Bash")])).toBe(
      "[tools: Bash x2, Read]",
    )
  })

  test("calls that failed or still run are counted", () => {
    expect(body([tool("Bash", "error"), tool("Bash"), tool("Bash", "error"), tool("Bash", "running")])).toBe(
      "[tools: Bash x4 (2 error, 1 running)]",
    )
    expect(body([tool("Bash"), tool("Read", "running")])).toBe("[tools: Bash, Read (running)]")
  })

  test("a call waiting for approval says so, and its request id stays", () => {
    const approval: ApprovalRequest = {
      id: "request-7",
      threadId: "t1",
      provider: "claude",
      kind: "command",
      callId: "waiting",
      title: "Run a command",
      detail: "rm -rf build",
    }
    const result = read([tool("Bash"), tool("Bash", "running", "waiting")], { approvals: [approval] })
    expect(result).toContain("- approval: Run a command (request_id: request-7)\n  detail: rm -rf build")
    expect(result).toContain("[tools: Bash x2 (1 waiting for approval)]")
  })

  test("an approval's long detail is cut and says how much is missing", () => {
    const approval: ApprovalRequest = {
      id: "request-8",
      threadId: "t1",
      provider: "claude",
      kind: "tool",
      title: "Run a tool",
      detail: "y".repeat(20_005),
    }
    expect(read([], { approvals: [approval] })).toContain("y [5 more characters]")
  })

  test("a sub-agent's own calls are left out, as they are for a thread on another machine", () => {
    const nested = { ...tool("Bash", "error"), parentCallId: "agent" }
    expect(body([tool("Agent", "done", "agent"), nested, tool("Read")])).toBe("[tools: Agent, Read]")
  })

  test("a server prefix stays only where two tools would share a name", () => {
    expect(body([tool("mcp__linear__search"), tool("mcp__docs__search"), tool("mcp__docs__open")])).toBe(
      "[tools: mcp__linear__search, mcp__docs__search, open]",
    )
  })
})

describe("edited files in a thread's text", () => {
  test("only files inside the workspace are relative", () => {
    expect(body([edit(`${WORKTREE}/a.ts`), edit(`${WORKTREE}-2/b.ts`), edit("/etc/hosts"), edit("a.ts")])).toBe(
      `[edited a.ts x2, ${WORKTREE}-2/b.ts, /etc/hosts]`,
    )
  })

  test("a path is resolved before it is compared with the workspace", () => {
    expect(body([edit(`${WORKTREE}/./a.ts`), edit(`${WORKTREE}/a.ts`), edit(`${WORKTREE}/../other/b.ts`)])).toBe(
      `[edited a.ts x2, ${WORKTREE}/../other/b.ts]`,
    )
  })

  test("a Windows workspace accepts either separator", () => {
    const windows = { ...worktree, path: "C:\\work\\app" }
    expect(
      body([edit("C:\\work\\app\\src\\a.ts"), edit("C:/work/app/src/a.ts"), edit("D:\\b.ts")], { worktree: windows }),
    ).toBe("[edited src\\a.ts x2, D:\\b.ts]")
  })

  test("without a worktree they are relative to the project folder", () => {
    expect(body([edit("/work/app/src/a.ts")], { worktree: null, thread: { ...thread, worktreeId: null } })).toBe(
      "[edited src/a.ts]",
    )
  })

  test("a long list is cut", () => {
    const files = Array.from({ length: 23 }, (_, index) => `f${index}.ts`)
    expect(body(files.map((file) => edit(`${WORKTREE}/${file}`)))).toBe(
      `[edited ${files.slice(0, 20).join(", ")} and 3 more]`,
    )
  })
})
