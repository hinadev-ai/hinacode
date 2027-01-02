import { describe, expect, test } from "@effect/vitest"
import type { AgentEvent } from "./agent.ts"
import type { Message, MessagePart } from "./domain.ts"
import {
  compactMessage,
  compactPushes,
  previewMessage,
  previewTranscriptMessage,
  publishPreview,
  previewPush,
  TOOL_OUTPUT_PREVIEW_CHARS,
  TRANSCRIPT_PAGE_BYTES,
  toolSummary,
  transcriptPage,
  utf8ByteLength,
} from "./compactTranscript.ts"
import { OUTLINE_MAX_BLOCKS } from "./documentOutline.ts"
import { foldEvent } from "./foldEvent.ts"
import { ownParts } from "./activityFold.ts"
import { outputText, sharedFileIn, sharedFileResult } from "./agent.ts"
import { threadContacts } from "./threadContacts.ts"
import { latestTodos } from "./todos.ts"

const message = (parts: Message["parts"]): Message => ({
  id: "m",
  threadId: "t",
  role: "assistant",
  parts,
  createdAt: "2026-10-18T00:00:00.000Z",
  completedAt: null,
  usage: null,
  forkPoint: null,
})

describe("compactMessage", () => {
  test("keeps each tool call's summary line and drops outputs and file diffs", () => {
    const compact = compactMessage(
      message([
        { type: "text", text: "Done." },
        {
          type: "tool_call",
          callId: "c",
          name: "Bash",
          input: { command: "cat <<EOF\nlong\nEOF", description: "Write a file" },
          output: "a\nb",
          fullOutputBytes: 3,
          status: "done",
        },
        {
          type: "tool_call",
          callId: "w",
          name: "Write",
          input: { file_path: "a.ts", content: "x" },
          status: "running",
        },
        { type: "tool_call", callId: "t", name: "ExitPlanMode", input: { plan: "Ship it" }, status: "done" },
        { type: "file_change", path: "a.ts", diff: "@@ -1 +1 @@" },
      ]),
    )
    expect(compact.parts).toStrictEqual([
      { type: "text", text: "Done." },
      { type: "tool_call", callId: "c", name: "Bash", input: { command: "cat <<EOF" }, status: "done" },
      { type: "tool_call", callId: "w", name: "Write", input: { file_path: "a.ts" }, status: "running" },
      { type: "tool_call", callId: "t", name: "ExitPlanMode", input: {}, status: "done" },
      { type: "file_change", path: "a.ts", diff: "" },
    ])
  })

  test("keeps multi-file patch paths and streaming tool startedAt across compaction", () => {
    const patch: MessagePart = {
      type: "tool_call",
      callId: "p1",
      name: "Edit",
      input: {
        path: "a.ts, b.ts",
        changes: [
          { path: "a.ts", kind: "update", diff: "+1" },
          { path: "b.ts", kind: "update", diff: "+2" },
        ],
      },
      status: "done",
      startedAt: "2026-10-18T00:02:00.000Z",
    }
    const streaming = compactMessage(message([patch]))
    expect(streaming.parts[0]).toStrictEqual({
      type: "tool_call",
      callId: "p1",
      name: "Edit",
      input: { path: "a.ts, b.ts", changes: [{ path: "a.ts" }, { path: "b.ts" }] },
      status: "done",
      startedAt: "2026-10-18T00:02:00.000Z",
    })
    const completed = compactMessage({ ...message([patch]), completedAt: "2026-10-18T00:03:00.000Z" })
    expect(completed.parts[0]).toStrictEqual({
      type: "tool_call",
      callId: "p1",
      name: "Edit",
      input: { path: "a.ts, b.ts", changes: [{ path: "a.ts" }, { path: "b.ts" }] },
      status: "done",
    })
  })

  test("leaves out the calls a sub-agent made", () => {
    const compact = compactMessage(
      message([
        { type: "tool_call", callId: "agent", name: "Agent", input: { description: "Explore" }, status: "done" },
        { type: "tool_call", callId: "c", name: "Read", input: {}, status: "done", parentCallId: "agent" },
      ]),
    )
    expect(compact.parts.map((part) => part.type === "tool_call" && part.callId)).toStrictEqual(["agent"])
  })

  test("keeps the id a created task reports, so a later update finds it", () => {
    const parts: Message["parts"] = [
      {
        type: "tool_call",
        callId: "create",
        name: "TaskCreate",
        input: { subject: "Ship it", description: "Ship the release" },
        output: "Task #7 created successfully: Ship it",
        status: "done",
      },
      {
        type: "tool_call",
        callId: "update",
        name: "TaskUpdate",
        input: { taskId: "7", status: "completed" },
        status: "done",
      },
    ]
    expect(latestTodos([compactMessage(message(parts))])).toStrictEqual([{ text: "Ship it", status: "completed" }])
    const finished = compactPushes()({
      type: "thread.event",
      threadId: "t",
      messageId: "m",
      event: {
        type: "tool_call_finished",
        callId: "create",
        output: "Task #7 created successfully: Ship it",
        isError: false,
      },
    } as never)
    expect((finished as { event: { output: unknown } }).event.output).toBe("Task #7 created successfully: Ship it")
  })
})

describe("toolSummary", () => {
  test("reads the first field that names what the call touched", () => {
    expect(toolSummary({ description: "List", command: "ls\n-la" })).toStrictEqual({ key: "command", line: "ls" })
    expect(toolSummary({ todos: [] })).toBeNull()
    expect(toolSummary("raw")).toBeNull()
  })

  test("names the same subject the desktop does", () => {
    expect(toolSummary({ query: "effect schema" })).toStrictEqual({ key: "query", line: "effect schema" })
    expect(toolSummary({ notebook_path: "a.ipynb" })).toStrictEqual({ key: "notebook_path", line: "a.ipynb" })
    expect(toolSummary({ path: "src", pattern: "TODO" })).toStrictEqual({ key: "pattern", line: "TODO" })
  })
})

const fold = (agentEvents: ReadonlyArray<AgentEvent>) =>
  agentEvents.reduce((folded, event) => foldEvent(folded, event, "2026-10-18T00:00:00.000Z"), message([]))
const calls = (folded: Message) =>
  folded.parts.flatMap((part) => (part.type === "tool_call" ? [{ callId: part.callId, input: part.input }] : []))

const childStarted = (threadId: string) =>
  ({
    type: "thread.event",
    seq: 0,
    threadId,
    event: { type: "tool_call_started", callId: "c", name: "Read", input: {}, parentCallId: "agent" },
  }) as const
const finishedIn = (threadId: string) =>
  ({
    type: "thread.event",
    seq: 1,
    threadId,
    event: { type: "tool_call_finished", callId: "c", output: "", isError: false },
  }) as const

describe("a compact transcript", () => {
  const events: ReadonlyArray<AgentEvent> = [
    { type: "tool_call_started", callId: "agent", name: "Agent", input: { description: "Explore" } },
    { type: "tool_call_started", callId: "read", name: "Read", input: { file_path: "a.ts" }, parentCallId: "agent" },
    { type: "tool_call_finished", callId: "read", output: "x", isError: false },
    { type: "tool_call_finished", callId: "agent", output: "found it", isError: false },
    { type: "tool_call_started", callId: "search", name: "WebSearch", input: { query: "effect schema" } },
    { type: "tool_call_finished", callId: "search", output: "results", isError: false },
  ]
  const compactPush = compactPushes()
  const pushed = events.map((event, seq) => compactPush({ type: "thread.event", seq, threadId: "t", event }))
  const live = pushed.flatMap((push) => (push?.type === "thread.event" ? [push.event as AgentEvent] : []))

  test("shows the same calls live as after reload", () => {
    expect(calls(fold(live))).toStrictEqual(calls(compactMessage(fold(events))))
    expect(calls(fold(live))).toStrictEqual([
      { callId: "agent", input: { description: "Explore" } },
      { callId: "search", input: { query: "effect schema" } },
    ])
  })

  test("sends the phone nothing about a sub-agent's calls", () => {
    expect(live.filter((event) => "callId" in event && event.callId === "read")).toStrictEqual([])
  })

  test("drops a sub-agent's finished call only in the thread it started in", () => {
    const compact = compactPushes()
    compact(childStarted("a"))
    expect(compact(finishedIn("b"))).not.toBeNull()
    expect(compact(finishedIn("a"))).toBeNull()
  })

  test("forgets a thread's sub-agent calls when its turn ends", () => {
    const turnEnds: ReadonlyArray<AgentEvent> = [
      { type: "turn_completed" },
      { type: "turn_failed", message: "boom" },
      { type: "turn_limited", limit: { kind: "usage", message: "limit hit", reset: null } },
    ]
    for (const turnEnd of turnEnds) {
      const compact = compactPushes()
      compact(childStarted("a"))
      compact({ type: "thread.event", seq: 2, threadId: "a", event: turnEnd })
      expect(compact(finishedIn("a"))).not.toBeNull()
    }
  })
})

const sized = (id: string, chars: number, char = "x"): Message => ({
  ...message([{ type: "text", text: char.repeat(chars) }]),
  id,
})
const ids = (page: { messages: ReadonlyArray<Message> }) => page.messages.map((m) => m.id)
const utf8Bytes = (messages: ReadonlyArray<Message>) => new TextEncoder().encode(JSON.stringify(messages)).length

describe("transcriptPage", () => {
  const transcript = ["a", "b", "c", "d"].map((id) => sized(id, 400))
  const two = utf8Bytes(transcript.slice(2))

  test("takes the newest messages that fit and says older ones remain", () => {
    const page = transcriptPage(transcript, undefined, two)
    expect(ids(page)).toStrictEqual(["c", "d"])
    expect(page.hasEarlier).toBe(true)
  })

  test("counts the array's brackets and commas", () => {
    expect(ids(transcriptPage(transcript, undefined, two - 1))).toStrictEqual(["d"])
  })

  test("continues before a message, down to the first", () => {
    expect(ids(transcriptPage(transcript, "c", two))).toStrictEqual(["a", "b"])
    expect(transcriptPage(transcript, "c", two).hasEarlier).toBe(false)
    expect(transcriptPage(transcript, "a", two)).toStrictEqual({ messages: [], hasEarlier: false })
  })

  test.each([
    ["CJK", "漢"],
    ["emoji", "😀"],
  ])("fits a page of %s text in the budget by its UTF-8 bytes", (_name, char) => {
    const wide = ["a", "b", "c", "d", "e", "f", "g"].map((id) => sized(id, 10_000, char))
    const page = transcriptPage(wide, undefined)
    expect(utf8Bytes(page.messages)).toBeLessThanOrEqual(TRANSCRIPT_PAGE_BYTES)
    expect(utf8Bytes(wide.slice(-page.messages.length - 1))).toBeGreaterThan(TRANSCRIPT_PAGE_BYTES)
    expect(page.hasEarlier).toBe(true)
  })

  test("always returns one message, however large", () => {
    expect(ids(transcriptPage([...transcript, sized("huge", 30_000, "😀")], undefined))).toStrictEqual(["huge"])
  })

  test("an unknown message gives an empty page", () => {
    expect(transcriptPage(transcript, "gone")).toStrictEqual({ messages: [], hasEarlier: false })
  })
})

const call = (output: unknown): Message["parts"][number] => ({
  type: "tool_call",
  callId: "c",
  name: "Bash",
  input: { command: "seq" },
  output,
  status: "done",
})

describe("previewMessage", () => {
  const lines = Array.from({ length: 1000 }, (_, line) => `line ${line}`).join("\n")

  test("keeps the whole lines at the end of a long string output and records its full size", () => {
    const [part] = previewMessage(message([call(lines)])).parts
    const preview = part?.type === "tool_call" ? String(part.output) : ""
    expect(part).toMatchObject({ fullOutputBytes: lines.length })
    expect(preview.length).toBeLessThanOrEqual(TOOL_OUTPUT_PREVIEW_CHARS)
    expect(preview).toMatch(/^line \d+\n/)
    expect(lines.endsWith(preview)).toBe(true)
  })

  test("cuts a long output without line breaks at the limit and counts UTF-8 bytes", () => {
    const wide = "漢".repeat(TOOL_OUTPUT_PREVIEW_CHARS + 1)
    expect(previewMessage(message([call(wide)])).parts).toStrictEqual([
      { ...call("漢".repeat(TOOL_OUTPUT_PREVIEW_CHARS)), fullOutputBytes: wide.length * 3 },
    ])
  })

  test("leaves a sub-agent's report whole", () => {
    const reports = ["Agent", "Task", "mcp__hinacode__run_agent", "run_agent"].map((name) => ({ ...call(lines), name }))
    expect(previewMessage(message(reports)).parts).toStrictEqual(reports)
  })

  test("leaves short and structured outputs whole", () => {
    const parts = [call("x".repeat(TOOL_OUTPUT_PREVIEW_CHARS)), call([{ type: "text", text: lines }])]
    expect(previewMessage(message(parts)).parts).toStrictEqual(parts)
  })
})

describe("previewTranscriptMessage", () => {
  const own = { ...call("x".repeat(TOOL_OUTPUT_PREVIEW_CHARS * 2)), callId: "own" }
  const nested = { ...call("nested"), callId: "nested", parentCallId: "agent" }

  test("drops sub-agent calls from a completed message and previews the thread's own calls", () => {
    const completed = { ...message([own, nested]), completedAt: "2026-10-18T00:00:01.000Z" }
    expect(previewTranscriptMessage(completed).parts).toStrictEqual(previewMessage(message([own])).parts)
  })

  test("keeps a running sub-agent call in a message that steering completed", () => {
    const running = { ...nested, status: "running" as const }
    const completed = { ...message([own, nested, running]), completedAt: "2026-10-18T00:00:01.000Z" }
    expect(previewTranscriptMessage(completed).parts).toStrictEqual(previewMessage(message([own, running])).parts)
  })

  test("keeps sub-agent calls in an open message", () => {
    expect(previewTranscriptMessage(message([own, nested]))).toStrictEqual(previewMessage(message([own, nested])))
  })
})

describe("previewPush", () => {
  test("shortens a finished call's long output and leaves other events alone", () => {
    const long = "x".repeat(TOOL_OUTPUT_PREVIEW_CHARS * 2)
    const finished = previewPush({
      type: "thread.event",
      seq: 1,
      threadId: "t",
      event: { type: "tool_call_finished", callId: "c", output: long, isError: false },
    })
    expect(finished).toStrictEqual({
      type: "thread.event",
      seq: 1,
      threadId: "t",
      event: {
        type: "tool_call_finished",
        callId: "c",
        output: long.slice(-TOOL_OUTPUT_PREVIEW_CHARS),
        fullOutputBytes: long.length,
        isError: false,
      },
    })
    const delta = { type: "thread.event", seq: 2, threadId: "t", event: { type: "text_delta", text: long } } as const
    expect(previewPush(delta)).toBe(delta)
  })
})

const compacted = (part: MessagePart) =>
  compactMessage(message([part])).parts[0] as Extract<MessagePart, { type: "tool_call" }>
const finished = (output: unknown, isError = false) =>
  compactPushes()({
    type: "thread.event",
    seq: 1,
    threadId: "t",
    event: { type: "tool_call_finished", callId: "c", output, isError },
  })

describe("a publish call when compact", () => {
  const document = `# Release plan\n\n> [!NOTE]\n> Ship on Friday.\n\n## Goal\n\n${"Words go here. ".repeat(70_000)}\n`
  const publishedLine =
    'Published document doc-1 version 3: "Release plan". To update it, pass id "doc-1" and revision 4.'
  const publish = (overrides: Partial<Extract<MessagePart, { type: "tool_call" }>> = {}): MessagePart => ({
    type: "tool_call",
    callId: "c",
    name: "mcp__hinacode__publish_document",
    input: { title: "Release plan", markdown: document, auto_open: true },
    output: publishedLine,
    status: "done",
    ...overrides,
  })
  test("keeps the title and outline and never the Markdown", () => {
    const part = compacted(publish())
    expect(part.input).toEqual({
      title: "Release plan",
      outline: {
        title: "Release plan",
        lede: "Ship on Friday.",
        blocks: [
          { kind: "heading", level: 1, text: "Release plan" },
          { kind: "callout", tone: "note" },
          { kind: "heading", level: 2, text: "Goal" },
          { kind: "text", length: 2048 },
        ],
      },
    })
    expect(JSON.stringify(part).includes("Words go here")).toBe(false)
  })

  test("fits a page, however large the document", () => {
    const heading = "## 見出し\n\n".repeat(OUTLINE_MAX_BLOCKS)
    const part = compacted(
      publish({ input: { title: "標".repeat(100_000), markdown: `${heading}${"x".repeat(1 << 20)}` } }),
    )
    expect(new TextEncoder().encode(JSON.stringify(part)).length).toBeLessThan(TRANSCRIPT_PAGE_BYTES / 8)
  })

  test("keeps a page's title and none of its files", () => {
    const part = compacted(
      publish({
        name: "publish_artifact",
        input: { id: "page-1", title: "Report", files: [{ path: "index.html", content: "<h1>Hi</h1>" }] },
      }),
    )
    expect(part.input).toEqual({ id: "page-1", title: "Report" })
  })

  test("keeps only the first line of a successful publish, also from structured output", () => {
    const report = `${publishedLine}\n\nThe page's inspection report.`
    const blocks = [
      { type: "text", text: report },
      { type: "image", data: "aaaa", mimeType: "image/png" },
    ]
    expect(compacted(publish({ output: report })).output).toBe(publishedLine)
    expect(compacted(publish({ output: blocks })).output).toBe(publishedLine)
    expect(finished(report)).toMatchObject({ event: { output: publishedLine } })
    expect(finished(blocks)).toMatchObject({ event: { output: publishedLine } })
  })

  test("keeps the first line of a publish from Codex, which wraps the blocks in content", () => {
    const codexResult = { content: [{ type: "text", text: `${publishedLine}\n\nMore.` }], structuredContent: null }
    expect(compacted(publish({ output: codexResult })).output).toBe(publishedLine)
    expect(finished(codexResult)).toMatchObject({ event: { output: publishedLine } })
  })

  test("drops the document a conflict carries", () => {
    const conflict = "The developer edited document doc-1 after your revision 3.\n\n# Their whole document"
    expect(compacted(publish({ output: conflict, status: "error" })).output).toBeUndefined()
    expect(finished(conflict, true)).toMatchObject({ event: { output: "" } })
  })

  test("drops a failed publish's output even when it reads like a success", () => {
    expect(compacted(publish({ status: "error" })).output).toBeUndefined()
    expect(finished(publishedLine, true)).toMatchObject({ event: { output: "" } })
  })

  test("sends a running publish no output", () => {
    const { output: _output, ...running } = publish({ status: "running" }) as Extract<
      MessagePart,
      { type: "tool_call" }
    >
    expect(compacted(running).output).toBeUndefined()
    const started = compactPushes()({
      type: "thread.event",
      seq: 1,
      threadId: "t",
      event: {
        type: "tool_call_started",
        callId: "c",
        name: "mcp__hinacode__publish_document",
        input: { title: "Release plan", markdown: document },
      },
    })
    expect(JSON.stringify(started).includes("Words go here")).toBe(false)
    expect(started).toMatchObject({ event: { input: { title: "Release plan", outline: { title: "Release plan" } } } })
  })

  test("reads what an older server sends as nothing, and an older phone sees no summary", () => {
    expect(publishPreview({})).toEqual({ title: null, outline: null })
    expect(publishPreview({ title: "Plan", outline: { blocks: "not an outline" } })).toEqual({
      title: "Plan",
      outline: null,
    })
    const { title, outline } = publishPreview(compacted(publish()).input)
    expect(title).toBe("Release plan")
    expect(outline?.lede).toBe("Ship on Friday.")
    expect(toolSummary(compacted(publish()).input)).toBeNull()
  })

  test("leaves other tools as they were", () => {
    const bash: MessagePart = {
      type: "tool_call",
      callId: "b",
      name: "Bash",
      input: { command: "cat a\nb", title: "Not a publish", markdown: "# Not a document" },
      output: `${publishedLine}\nmore`,
      fullOutputBytes: 9,
      status: "done",
    }
    expect(compactMessage(message([bash])).parts).toEqual([
      { type: "tool_call", callId: "b", name: "Bash", input: { command: "cat a" }, status: "done" },
    ])
    expect(finished("ordinary output")).toEqual({
      type: "thread.event",
      seq: 1,
      threadId: "t",
      event: { type: "tool_call_finished", callId: "c", output: "", isError: false },
    })
  })

  test("keeps the skill name on Skill and read_skill calls", () => {
    const skill: MessagePart = {
      type: "tool_call",
      callId: "s1",
      name: "Skill",
      input: { skill: "electron", args: "ignored" },
      status: "done",
    }
    const readSkill: MessagePart = {
      type: "tool_call",
      callId: "s2",
      name: "read_skill",
      input: { name: "create-pr", extra: "ignored" },
      status: "done",
    }
    expect(compactMessage(message([skill, readSkill])).parts).toStrictEqual([
      { type: "tool_call", callId: "s1", name: "Skill", input: { skill: "electron" }, status: "done" },
      { type: "tool_call", callId: "s2", name: "read_skill", input: { name: "create-pr" }, status: "done" },
    ])
  })
})

describe("utf8ByteLength", () => {
  test("counts UTF-8 bytes via Buffer and matches TextEncoder when Buffer is unavailable", () => {
    const samples = ["", "plain ascii", "漢".repeat(5000), "hello 😀 世界"]
    const expected = samples.map((sample) => new TextEncoder().encode(sample).length)

    expect(samples.map(utf8ByteLength)).toStrictEqual(expected)

    const originalBuffer = globalThis.Buffer
    Object.defineProperty(globalThis, "Buffer", { value: undefined, configurable: true, writable: true })
    try {
      expect(samples.map(utf8ByteLength)).toStrictEqual(expected)
    } finally {
      Object.defineProperty(globalThis, "Buffer", { value: originalBuffer, configurable: true, writable: true })
    }
  })
})

describe("wire byte budgets", () => {
  test("compacts tool-heavy transcripts and live pushes by more than 90%", () => {
    const output = "line of output from a long command\n".repeat(1800)
    const content = "export const value = 'payload'\n".repeat(400)
    const diff = "+added line\n-removed line\n".repeat(300)
    const transcript: Array<Message> = Array.from({ length: 40 }, (_, index) => ({
      ...message(
        index % 2 === 0
          ? [{ type: "text", text: "Please update the module." }]
          : [
              { type: "text", text: "Updated the module and verified the test suite." },
              {
                type: "tool_call",
                callId: `call-${index}`,
                name: "Write",
                input: { file_path: `src/file-${index}.ts`, content },
                output,
                status: "done",
              },
              { type: "file_change", path: `src/file-${index}.ts`, diff },
            ],
      ),
      id: `m-${index}`,
      role: index % 2 === 0 ? "user" : "assistant",
      completedAt: "2026-10-18T00:01:00.000Z",
    }))

    const fullBytes = utf8ByteLength(JSON.stringify(transcript))
    const compact = transcript.map(compactMessage)
    const compactBytes = utf8ByteLength(JSON.stringify(compact))
    const page = transcriptPage(compact, undefined)

    expect(compactBytes / fullBytes).toBeLessThan(0.1)
    expect(utf8ByteLength(JSON.stringify(page.messages))).toBeLessThanOrEqual(TRANSCRIPT_PAGE_BYTES)

    const rawPushes = Array.from({ length: 10 }, (_, index) => [
      {
        type: "thread.event" as const,
        seq: index * 3 + 1,
        threadId: "t",
        event: {
          type: "tool_call_started" as const,
          callId: `c-${index}`,
          name: "Write",
          input: { file_path: `src/f-${index}.ts`, content },
        },
      },
      {
        type: "thread.event" as const,
        seq: index * 3 + 2,
        threadId: "t",
        event: { type: "tool_call_finished" as const, callId: `c-${index}`, output, isError: false },
      },
      {
        type: "thread.event" as const,
        seq: index * 3 + 3,
        threadId: "t",
        event: { type: "file_changed" as const, path: `src/f-${index}.ts`, diff },
      },
    ]).flat()

    const compactPush = compactPushes()
    const compactedPushes = rawPushes.flatMap((push) => {
      const next = compactPush(push)
      return next === null ? [] : [next]
    })

    const rawPushBytes = utf8ByteLength(JSON.stringify(rawPushes))
    const compactPushBytes = utf8ByteLength(JSON.stringify(compactedPushes))
    expect(compactPushBytes / rawPushBytes).toBeLessThan(0.1)
  })
})

describe("what a project conversation shows below a reply", () => {
  const call = (name: string, input: unknown, output: string): MessagePart => ({
    type: "tool_call",
    callId: name,
    name: `mcp__hinacode__${name}`,
    input,
    status: "done",
    output,
  })
  const file = { name: "invoices.csv", bytes: 2048, path: "/files/invoices.csv" }
  const parts = [
    call("create_thread", { title: "Site", prompt: "A long brief" }, 'Created thread w-1 "Site" and sent it.\nMore.'),
    call("send_to_thread", { threadId: "w-2", message: "A long message" }, "Queued message on thread w-2."),
    call("share_file", { path: "/files/invoices.csv", name: "Invoices" }, sharedFileResult(file)),
  ]

  test("survives in a compact transcript without the briefs", () => {
    const compact = compactMessage(message(parts))
    expect(threadContacts(ownParts(compact))).toEqual([
      { partIndex: 0, threadId: "w-1", title: "Site", starting: false },
      { partIndex: 1, threadId: "w-2", title: null, starting: false },
    ])
    const shared = compact.parts[2]
    expect(shared?.type === "tool_call" && sharedFileIn(outputText(shared.output))).toEqual(file)
    expect(JSON.stringify(compact)).not.toContain("A long")
  })

  test("survives while the reply is still running", () => {
    const compact = compactPushes()
    const outputOf = (output: string) => {
      const push = compact({
        type: "thread.event",
        threadId: "t",
        event: { type: "tool_call_finished", callId: "c", output, isError: false },
      } as Parameters<typeof compact>[0])
      return push?.type === "thread.event" && push.event.type === "tool_call_finished" ? push.event.output : null
    }
    expect(outputOf('Created thread w-1 "Site" and sent it.\nMore.')).toBe('Created thread w-1 "Site" and sent it.')
    expect(outputOf(sharedFileResult(file))).toBe(sharedFileResult(file))
    expect(outputOf("Some other output")).toBe("")
  })
})
