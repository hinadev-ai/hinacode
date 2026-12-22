import { describe, expect, test } from "@effect/vitest"
import type { MessagePart } from "../../shared/domain.ts"
import {
  countActivities,
  describeCommand,
  describeToolCall,
  formatActivityDuration,
  groupActivities,
  runningActivityLabel,
  skillsUsed,
  summarizeActivities,
  summarizeActivityPhrases,
  toolOutputImages,
} from "./toolCall.ts"

const bash = (callId: string, input: object = { command: `echo ${callId}` }): MessagePart => ({
  type: "tool_call",
  callId,
  name: "Bash",
  input,
  status: "done",
})
const read = (callId: string): MessagePart => ({
  type: "tool_call",
  callId,
  name: "Read",
  input: { file_path: "a.ts" },
  status: "done",
})
const text = (value: string): MessagePart => ({ type: "text", text: value })
const thinking = (value: string): Extract<MessagePart, { type: "reasoning" }> => ({ type: "reasoning", text: value })

const agent = (callId: string): MessagePart => ({
  type: "tool_call",
  callId,
  name: "Agent",
  input: { description: "Explore" },
  status: "running",
})

const indexed = (parts: ReadonlyArray<MessagePart>) => parts.map((part, index) => ({ part, index }))

describe("groupActivities", () => {
  test("groups consecutive activities between assistant replies and keeps original indices", () => {
    const parts = [text("look"), bash("a"), read("r"), bash("c"), text("done")]
    expect(groupActivities(indexed(parts))).toStrictEqual([
      { type: "part", part: parts[0], index: 0 },
      {
        type: "activity",
        parts: [
          { part: parts[1], index: 1 },
          { part: parts[2], index: 2 },
          { part: parts[3], index: 3 },
        ],
        index: 1,
      },
      { type: "part", part: parts[4], index: 4 },
    ])
  })

  test("groups a lone call, splits on replies and subagent calls", () => {
    const parts = [bash("a"), text("x"), read("r"), agent("s"), bash("c")]
    expect(groupActivities(indexed(parts)).map((block) => block.type)).toStrictEqual([
      "activity",
      "part",
      "activity",
      "part",
      "activity",
    ])
  })

  test("leaves a published artifact out of the fold, from Claude or Codex", () => {
    const claude = { ...bash("p"), name: "mcp__hinacode__publish_artifact", input: { title: "Report" } }
    const codex = { ...bash("q"), name: "publish_artifact", input: { type: "mcpToolCall", server: "hinacode" } }
    const parts = [bash("a"), claude, bash("b"), read("r"), codex, bash("c")]
    expect(groupActivities(indexed(parts)).map((block) => block.type)).toStrictEqual([
      "activity",
      "part",
      "activity",
      "part",
      "activity",
    ])
  })

  test("leaves a VM hand over out of the fold so its live screen stays in sight", () => {
    const handOver = { ...bash("h"), name: "mcp__hinacode__vm_hand_over", input: { request: "Sign in" } }
    const parts = [bash("a"), handOver, bash("b")]
    expect(groupActivities(indexed(parts)).map((block) => block.type)).toStrictEqual(["activity", "part", "activity"])
  })

  test("folds thinking between tool calls into the same block until the agent writes text", () => {
    const parts = [thinking("t1"), bash("a"), thinking("t2"), bash("b"), thinking("t3"), text("done")]
    expect(groupActivities(indexed(parts))).toStrictEqual([
      {
        type: "activity",
        parts: indexed(parts).slice(0, 5),
        index: 0,
      },
      { type: "part", part: parts[5], index: 5 },
    ])
  })

  test("groups thinking without tool calls into an activity block", () => {
    const parts = [thinking("t1"), thinking("t2"), text("done")]
    expect(groupActivities(indexed(parts)).map((block) => block.type)).toStrictEqual(["activity", "part"])
  })
})

describe("summarizeActivities", () => {
  test("names a single touched file and counts distinct files when multiple were touched", () => {
    const calls = [
      call("Read", { file_path: "/repo/src/a.ts" }),
      call("Read", { file_path: "/repo/src/a.ts" }),
      call("Read", { file_path: "/repo/src/b.ts" }),
      call("Edit", { file_path: "/repo/src/a.ts" }),
      call("MultiEdit", { file_path: "/repo/src/a.ts" }),
    ]
    expect(summarizeActivities(calls)).toBe("Edited a.ts, read 2 files")
    expect(
      summarizeActivityPhrases([call("Bash", { command: "ls" }), call("Read", { file_path: "/assets/hinacode.webp" })]),
    ).toStrictEqual([{ prefix: "Ran 1 command" }, { prefix: "read", target: "hinacode.webp" }])
  })

  test("leaves failed calls to the failed count instead of describing them as done", () => {
    const failed = (name: string, input: unknown) => ({ ...call(name, input), status: "error" as const })
    const calls = [
      call("Read", { file_path: "src/a.ts" }),
      failed("Read", { file_path: "src/missing.ts" }),
      failed("mcp__hinacode__publish_artifact", { title: "Report" }),
    ]
    expect(summarizeActivities(calls)).toBe("Read a.ts")
    expect(summarizeActivities([failed("Edit", { file_path: "a.ts", old_string: "a", new_string: "b" })])).toBe("")
  })

  test("summarizes reasoning-only groups as Thought", () => {
    expect(summarizeActivities([thinking("Look first.")])).toBe("Thought")
  })

  test("counts each file of a Codex patch, once across patches", () => {
    expect(summarizeActivities([codexPatch("a.ts", "b.ts"), codexPatch("b.ts", "c.ts")])).toBe("Edited 3 files")
  })

  test("treats a tool named like an object method as any other tool", () => {
    const unknown = summarizeActivities([call("frobnicate", {})])
    expect(summarizeActivities([call("toString", {})])).toBe(unknown.replace("frobnicate", "toString"))
    expect(summarizeActivities([call("constructor", {})])).toBe(unknown.replace("frobnicate", "constructor"))
  })

  test("calls a Write a write and names the file when one file was written", () => {
    expect(summarizeActivities([call("Write", { file_path: "dir/a.json", content: "{}" })])).toBe("Wrote a.json")
    expect(
      summarizeActivities([
        call("Write", { file_path: "a.json", content: "{}" }),
        call("Write", { file_path: "b.json", content: "{}" }),
      ]),
    ).toBe("Wrote 2 files")
  })

  test("leads with changes, then commands, and folds the rest past four into a count of calls", () => {
    const calls = [
      call("Grep", { pattern: "x" }),
      call("Bash", { command: "ls" }),
      call("Bash", { command: "pwd" }),
      call("Bash", { command: "pnpm test" }),
      call("WebSearch", { query: "x25519" }),
      call("mcp__linear__get_issue", { id: "1" }),
      call("Edit", { file_path: "a.ts" }),
      call("mcp__linear__create_issue", { title: "Follow up" }),
    ]
    expect(summarizeActivities(calls)).toBe("Edited a.ts, ran 3 commands, searched once, 3 more tools")
    expect(summarizeActivities(calls.slice(0, 4).toReversed())).toBe("Ran 3 commands, searched once")
    expect(summarizeActivities([calls[5]!, calls[1]!])).toBe("Ran 1 command, used linear")
  })
})

describe("runningActivityLabel", () => {
  test("describes running commands, named files, MCP servers, and thinking concisely", () => {
    expect(
      runningActivityLabel({
        kind: "running",
        call: { ...call("Bash", { command: "pnpm test" }), status: "running" },
        startedAt: undefined,
      }),
    ).toStrictEqual({ prefix: "Running command" })
    expect(
      runningActivityLabel({
        kind: "running",
        call: { ...call("Read", { file_path: "/repo/hinacode.webp" }), status: "running" },
        startedAt: undefined,
      }),
    ).toStrictEqual({ prefix: "Reading", target: "hinacode.webp" })
    expect(
      runningActivityLabel({
        kind: "running",
        call: { ...call("mcp__linear__get_issue", { id: "1" }), status: "running" },
        startedAt: undefined,
      }),
    ).toStrictEqual({ prefix: "Using linear" })
    expect(runningActivityLabel({ kind: "thinking", startedAt: undefined })).toStrictEqual({ prefix: "Thinking" })
  })
})

describe("formatActivityDuration", () => {
  test("skips sub-second waits and formats seconds, minutes, and hours", () => {
    expect(formatActivityDuration(0)).toBeNull()
    expect(formatActivityDuration(999)).toBeNull()
    expect(formatActivityDuration(40_000)).toBe("40s")
    expect(formatActivityDuration(125_000)).toBe("2m 5s")
    expect(formatActivityDuration(3_720_000)).toBe("1h 2m")
  })
})

describe("describeCommand", () => {
  test("prefers the agent's description of the command, else the command itself", () => {
    const described = bash("a", { command: "ls -la", description: "List repo contents" })
    expect(describeCommand(described as Extract<MessagePart, { type: "tool_call" }>)).toBe("List repo contents")
    expect(describeCommand(bash("b", { command: "ls -la" }) as Extract<MessagePart, { type: "tool_call" }>)).toBe(
      "ls -la",
    )
  })
})

const call = (name: string, input: unknown) =>
  ({ type: "tool_call", callId: name, name, input, status: "done" }) as Extract<MessagePart, { type: "tool_call" }>
const codex = (command: string) => call("Bash", { command: `/usr/bin/zsh -lc '${command}'` })
const codexPatch = (...paths: Array<string>) =>
  call("Edit", { path: paths.join(", "), changes: paths.map((path) => ({ path, kind: "update" })) })

describe("skillsUsed", () => {
  test("reads the skill from Claude's Skill tool and Muse's read_skill tool", () => {
    expect(skillsUsed(call("Skill", { skill: "create-pr" }))).toStrictEqual(["create-pr"])
    expect(skillsUsed(call("read_skill", { name: "verify-hinacode" }))).toStrictEqual(["verify-hinacode"])
  })

  test("treats a Codex command that only reads SKILL.md files as skill use", () => {
    expect(skillsUsed(codex("cat /home/me/.agents/skills/code-review/SKILL.md"))).toStrictEqual(["code-review"])
    expect(
      skillsUsed(codex("sed -n 1,200p .agents/skills/verify-hinacode/SKILL.md .agents/skills/unslop/SKILL.md")),
    ).toStrictEqual(["verify-hinacode", "unslop"])
  })

  test("leaves commands that do more than read skills, and other tools, alone", () => {
    expect(skillsUsed(call("Bash", { command: "cat README.md .agents/skills/verify-hinacode/SKILL.md" }))).toBeNull()
    expect(skillsUsed(call("Bash", { command: "cat .agents/skills/a/SKILL.md && pnpm test" }))).toBeNull()
    expect(skillsUsed(call("Read", { file_path: ".agents/skills/a/SKILL.md" }))).toBeNull()
    expect(skillsUsed(call("Skill", {}))).toBeNull()
  })

  test("counts each skill used as its own kind, even when one command reads several", () => {
    const calls = [
      call("Skill", { skill: "a" }),
      codex("cat skills/b/SKILL.md skills/c/SKILL.md"),
      call("Bash", { command: "ls" }),
    ]
    expect(countActivities(calls)).toStrictEqual([
      { category: "skill", server: "", count: 3, calls: 2, singleTarget: null },
      { category: "command", server: "", count: 1, calls: 1, singleTarget: null },
    ])
  })
})

test("names another server's MCP tool by server and tool, with its title instead of raw arguments", () => {
  expect(describeToolCall({ name: "mcp__linear__create_issue", input: { title: "Follow up", teamId: "t1" } })).toEqual({
    name: "linear/create_issue",
    summary: "Follow up",
  })
})

test("prefers an MCP tool's command or path over whichever string comes first", () => {
  expect(describeToolCall({ name: "mcp__terminal__exec", input: { cwd: "/repo", command: "pnpm test" } })).toEqual({
    name: "terminal/exec",
    summary: "pnpm test",
  })
})

test("labels every tool the HinaCode MCP server registers", () => {
  const sources = import.meta.glob(
    ["../../main/mcp/tools/*.ts", "!**/*.test.ts", "../../../packages/artifacts/src/tools.ts"],
    {
      query: "?raw",
      import: "default",
      eager: true,
    },
  )
  const names = Object.entries(sources).flatMap(([path, source]) =>
    [
      ...String(source).matchAll(
        path.endsWith("artifacts/src/tools.ts") ? /^ {2}([a-z_]+): tool\(/gm : /make\(\s*"([a-z_]+)"/g,
      ),
    ].map((match) => match[1]!),
  )
  expect(names.length).toBeGreaterThan(30)
  for (const name of names)
    expect(describeToolCall({ name: `mcp__hinacode__${name}`, input: {} }).name).not.toContain("_")
})

const savedImage = {
  id: "image-1",
  name: "image.png",
  path: "/data/attachments/t/image.png",
  mime: "image/png",
  kind: "image",
  bytes: 1,
}

test.each([
  ["a block list", [{ type: "image", mimeType: "image/png", attachment: savedImage }]],
  ["Codex's MCP wrapper", { content: [{ type: "image", mimeType: "image/png", attachment: savedImage }] }],
])("finds the image saved in %s", (_shape, output) => {
  expect(toolOutputImages(output)).toEqual([savedImage])
})

test.each([
  ["no output", undefined],
  ["text", "done"],
  ["an image saved before previews existed", [{ type: "image", mimeType: "image/png" }]],
  ["a malformed attachment", [{ type: "image", attachment: { path: "/etc/passwd" } }]],
])("finds no image in %s", (_shape, output) => {
  expect(toolOutputImages(output)).toEqual([])
})
