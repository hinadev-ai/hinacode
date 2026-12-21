import { describe, expect, test } from "@effect/vitest"
import {
  completionAt,
  continueList,
  continueQuote,
  endsWithClosedFence,
  highlight,
  indentList,
  leadingSkill,
  listBackspace,
  matchFiles,
  quoteBackspace,
  matchPullRequests,
  matchThreads,
  segmentText,
  suggestionsFor,
  type TextEdit,
} from "./composerSyntax.ts"
import type { TerminalSession } from "./domain.ts"

const known = {
  commands: new Set(["/kalan-mode", "$verify-hinacode"]),
  files: new Set(["src/main/ipc.ts"]),
  threads: new Set(["t-1"]),
  terminals: new Set(["term-1"]),
  artifacts: new Set(["k3x9q2m7a1bz"]),
}

const typeShiftEnter = (text: string, caret = text.length) => {
  const edit = continueList(text, caret, caret)
  return edit && text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

type ListKey = (text: string, caret: number) => TextEdit | null
const shiftEnter: ListKey = (text, caret) => continueList(text, caret, caret)
const tab: ListKey = (text, caret) => indentList(text, caret, 1)
const shiftTab: ListKey = (text, caret) => indentList(text, caret, -1)

const press = (withCaret: string, key: ListKey) => {
  const caret = withCaret.indexOf("|")
  const text = withCaret.replace("|", "")
  const edit = key(text, caret)
  if (edit === null) return null
  const next = text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
  return `${next.slice(0, edit.anchor)}|${next.slice(edit.anchor)}`
}

describe("continueList", () => {
  test("starts the next bullet, number or task with the same indent", () => {
    expect(typeShiftEnter("- first")).toBe("- first\n- ")
    expect(typeShiftEnter("  * nested")).toBe("  * nested\n  * ")
    expect(typeShiftEnter("9. ninth")).toBe("9. ninth\n10. ")
    expect(typeShiftEnter("1) one")).toBe("1) one\n2) ")
    expect(typeShiftEnter("- [x] done")).toBe("- [x] done\n- [ ] ")
  })

  test("carries the text after the caret into the new item", () => {
    const edit = continueList("- split here", 8, 8)
    expect(edit).toStrictEqual({ from: 8, to: 8, insert: "\n- ", anchor: 11 })
  })

  test("ends the list on an empty item", () => {
    expect(continueList("- a\n- ", 6, 6)).toStrictEqual({ from: 4, to: 6, insert: "", anchor: 4 })
    expect(typeShiftEnter("- a\n2. ")).toBe("- a\n")
  })

  test("leaves plain lines, the marker itself and fenced code alone", () => {
    expect(typeShiftEnter("plain")).toBeNull()
    expect(typeShiftEnter("-dash")).toBeNull()
    expect(continueList("- item", 1, 1)).toBeNull()
    expect(typeShiftEnter("```\n- in code")).toBeNull()
    expect(typeShiftEnter("```\n```\n- after code")).toBe("```\n```\n- after code\n- ")
  })

  test("renumbers the ordered items after the new one", () => {
    expect(press("1. first|\n2. second", shiftEnter)).toBe("1. first\n2. |\n3. second")
    expect(press("3. c|\n4. d\n- other", shiftEnter)).toBe("3. c\n4. |\n5. d\n- other")
    expect(press("1. a\n   1. x|\n   2. y\n2. b", shiftEnter)).toBe("1. a\n   1. x\n   2. |\n   3. y\n2. b")
  })

  test("keeps nested items under a number that grows a digit", () => {
    expect(press("8. a|\n9. b\n   - child", shiftEnter)).toBe("8. a\n9. |\n10. b\n    - child")
  })

  test("continues when the selection ends right before the item text", () => {
    expect(continueList("- one two", 2, 5)).toStrictEqual({ from: 2, to: 5, insert: "\n- ", anchor: 5 })
    expect(continueList("- one\n- two three", 2, 11)).toStrictEqual({ from: 2, to: 11, insert: "\n- ", anchor: 5 })
  })

  test("moves an empty nested item up a level", () => {
    expect(press("1. a\n   - x\n   - |", shiftEnter)).toBe("1. a\n   - x\n2. |")
    expect(press("1. a\n   1. |\n2. b", shiftEnter)).toBe("1. a\n2. |\n3. b")
  })
})

describe("indentList", () => {
  test("nests an item under the one above and renumbers both levels", () => {
    expect(press("- a\n- |b", tab)).toBe("- a\n  - |b")
    expect(press("1. a\n2. b|\n3. c", tab)).toBe("1. a\n   1. b|\n2. c")
    expect(press("1. a\n   1. x\n2. |b", tab)).toBe("1. a\n   1. x\n   2. |b")
  })

  test("reuses the indent of the existing nested items, tabs included", () => {
    expect(press("- parent\n\t- one\n- two|", tab)).toBe("- parent\n\t- one\n\t- two|")
  })

  test("keeps a caret that sits before the marker", () => {
    expect(press("- a\n|- b", tab)).toBe("- a\n  |- b")
  })

  test("carries the nested items along", () => {
    expect(press("- a\n- b|\n  - c", tab)).toBe("- a\n  - b|\n    - c")
    expect(press("- a\n  - b|\n    - c", shiftTab)).toBe("- a\n- b|\n  - c")
  })

  test("lifts an item to its parent's list", () => {
    expect(press("1. a\n   1. |b\n2. c", shiftTab)).toBe("1. a\n2. |b\n3. c")
    expect(press("1. a\n   1. x\n   2. |y\n   3. z", shiftTab)).toBe("1. a\n   1. x\n2. |y\n   1. z")
  })

  test("keeps the item in place when it cannot move, and ignores text outside lists", () => {
    expect(press("- |a", tab)).toBe("- |a")
    expect(press("- |a", shiftTab)).toBe("- |a")
    expect(press("plain|", tab)).toBeNull()
    expect(press("```\n- in code|", tab)).toBeNull()
  })
})

describe("listBackspace", () => {
  test("removes the marker when the caret sits right after it", () => {
    expect(listBackspace("  - ", 4)).toStrictEqual({ from: 2, to: 4, insert: "", anchor: 2 })
    expect(listBackspace("12. ", 4)).toStrictEqual({ from: 0, to: 4, insert: "", anchor: 0 })
    expect(listBackspace("- text", 2)).toStrictEqual({ from: 0, to: 2, insert: "", anchor: 0 })
  })

  test("leaves every other caret to the normal backspace", () => {
    expect(listBackspace("- text", 4)).toBeNull()
    expect(listBackspace("plain", 5)).toBeNull()
  })
})

describe("continueQuote", () => {
  test("starts the next line as a quote and carries the text after the caret", () => {
    expect(continueQuote("> first", 7, 7)).toStrictEqual({ from: 7, to: 7, insert: "\n> ", anchor: 10 })
    expect(continueQuote("a\n> split here", 9, 10)).toStrictEqual({ from: 9, to: 10, insert: "\n> ", anchor: 12 })
  })

  test("ends the quote on an empty line", () => {
    expect(continueQuote("> a\n> ", 6, 6)).toStrictEqual({ from: 4, to: 6, insert: "", anchor: 4 })
  })

  test("leaves plain lines, the marker itself and fenced code alone", () => {
    expect(continueQuote("plain", 5, 5)).toBeNull()
    expect(continueQuote(">tight", 6, 6)).toBeNull()
    expect(continueQuote("> quote", 1, 1)).toBeNull()
    expect(continueQuote("```\n> in code", 13, 13)).toBeNull()
  })
})

describe("quoteBackspace", () => {
  test("removes the marker right before the caret and nothing of the quote's text", () => {
    expect(quoteBackspace("a\n>  indented", 4)).toStrictEqual({ from: 2, to: 4, insert: "", anchor: 2 })
  })

  test("leaves the rest of a quote, plain lines and fenced code alone", () => {
    expect(quoteBackspace("> quote", 3)).toBeNull()
    expect(quoteBackspace("a > b", 4)).toBeNull()
    expect(quoteBackspace("```\n> in code", 6)).toBeNull()
  })
})

describe("highlight", () => {
  test("marks a quote's marker at the start of a line, and what the quote holds", () => {
    const text = "> see `code`\n >not\na > b\n```\n> in code\n```"
    const segments = highlight(text, known)
    expect(segments.map(segmentText).join("")).toBe(text)
    expect(segments.filter((segment) => segment.kind !== "text" && segment.kind !== "fence")).toStrictEqual([
      { kind: "quote", text: "> " },
      { kind: "code", text: "`code`" },
    ])
  })

  test("marks bullets, inline code and known commands, and keeps every character", () => {
    const text =
      "This is kalan\n* item\n  - nested\n1. first\n`hello` and /kalan-mode\n/usr/bin is a path\nsee @src/main/ipc.ts, not @nope or a@b.c"
    const segments = highlight(text, known)
    expect(segments.map(segmentText).join("")).toBe(text)
    expect(segments.filter((segment) => segment.kind !== "text")).toStrictEqual([
      { kind: "bullet", text: "*" },
      { kind: "bullet", text: "-" },
      { kind: "bullet", text: "1." },
      { kind: "code", text: "`hello`" },
      { kind: "command", text: "/kalan-mode" },
      { kind: "mention", text: "@src/main/ipc.ts" },
    ])
  })

  test("marks bold text and a thematic break on its own line", () => {
    const text = "a **bold** b\n---\n***\n** not bold**\nx --- y"
    const segments = highlight(text, known)
    expect(segments.map(segmentText).join("")).toBe(text)
    expect(segments.filter((segment) => segment.kind !== "text")).toStrictEqual([
      { kind: "strong", text: "**bold**" },
      { kind: "rule", text: "---" },
      { kind: "rule", text: "***" },
    ])
  })

  test("keeps a fenced block whole, with its language, and nothing inside it as a command", () => {
    const text = "run\n```ts title=a.ts\nconst a = 1\n/kalan-mode\n```\nafter"
    expect(highlight(text, known)).toStrictEqual([
      { kind: "text", text: "run\n" },
      { kind: "fence", language: "ts", open: "```ts title=a.ts", lines: ["const a = 1", "/kalan-mode"], close: "```" },
      { kind: "text", text: "\nafter" },
    ])
  })

  test("keeps every character of empty and unclosed fences", () => {
    for (const text of ["```\n```", "```\n\n```", "```py", "```py\nx = 1\n"])
      expect(highlight(text, known).map(segmentText).join("")).toBe(text)
  })

  test("marks every known command, also before punctuation and Japanese text", () => {
    const text = "/kalan-mode first, then $verify-hinacode. Again /kalan-mode、and /kalan-modeで。Not /kalan-modes"
    const segments = highlight(text, known)
    expect(segments.map(segmentText).join("")).toBe(text)
    expect(
      segments.filter((segment) => segment.kind === "command").map((segment) => segmentText(segment)),
    ).toStrictEqual(["/kalan-mode", "$verify-hinacode", "/kalan-mode", "/kalan-mode"])
  })

  test("marks mentions of known threads only", () => {
    expect(
      highlight("ask @thread:t-1. and @thread:t-2", known).filter((segment) => segment.kind !== "text"),
    ).toStrictEqual([{ kind: "mention", text: "@thread:t-1" }])
  })

  test("marks mentions of known terminals only, and keeps the kinds apart", () => {
    expect(
      highlight("see @terminal:term-1, @terminal:gone and @thread:term-1", known).filter(
        (segment) => segment.kind !== "text",
      ),
    ).toStrictEqual([{ kind: "mention", text: "@terminal:term-1" }])
  })

  test("marks mentions of known artifacts only", () => {
    expect(
      highlight("fix @artifact:k3x9q2m7a1bz. and @artifact:deleted", known).filter(
        (segment) => segment.kind !== "text",
      ),
    ).toStrictEqual([{ kind: "mention", text: "@artifact:k3x9q2m7a1bz" }])
  })

  test("marks every secret mention, since its name is its label", () => {
    expect(
      highlight("use @secret:OPENAI_API_KEY and @secret:ANY", known).filter((segment) => segment.kind !== "text"),
    ).toStrictEqual([
      { kind: "mention", text: "@secret:OPENAI_API_KEY" },
      { kind: "mention", text: "@secret:ANY" },
    ])
  })

  test("leaves an unclosed backtick as text", () => {
    expect(highlight("a `b", known)).toStrictEqual([{ kind: "text", text: "a `b" }])
  })
})

describe("completionAt", () => {
  test("finds the command being typed at the caret, at line start or after a space", () => {
    expect(completionAt("/kal", 4)).toStrictEqual({ trigger: "/", query: "kal", start: 0, end: 4 })
    expect(completionAt("use $ver now", 8)).toStrictEqual({ trigger: "$", query: "ver", start: 4, end: 8 })
    expect(completionAt("read @src/ma", 12)).toStrictEqual({ trigger: "@", query: "src/ma", start: 5, end: 12 })
    expect(completionAt("see #26", 7)).toStrictEqual({ trigger: "#", query: "26", start: 4, end: 7 })
  })

  test("covers the whole token when the caret is inside it", () => {
    expect(completionAt("x /kalan-mode y", 5)).toStrictEqual({ trigger: "/", query: "ka", start: 2, end: 13 })
  })

  test("ignores triggers inside words and after whitespace has been typed", () => {
    expect(completionAt("src/foo", 7)).toBeNull()
    expect(completionAt("a@b.c", 5)).toBeNull()
    expect(completionAt("/kalan-mode ", 12)).toBeNull()
    expect(completionAt("plain", 5)).toBeNull()
    expect(completionAt("a#1", 3)).toBeNull()
  })

  test("leaves a Markdown heading alone", () => {
    expect(completionAt("## Plan", 2)).toBeNull()
    expect(completionAt("# Plan", 1)).toStrictEqual({ trigger: "#", query: "", start: 0, end: 1 })
  })
})

describe("matchPullRequests", () => {
  test("matches a number prefix or a title substring", () => {
    const pullRequests = [
      { number: 261, title: "Reopen the last route" },
      { number: 26, title: "Add the ports panel" },
      { number: 12, title: "Persist ROUTE state" },
    ]
    expect(matchPullRequests(pullRequests, "26").map((pr) => pr.number)).toStrictEqual([261, 26])
    expect(matchPullRequests(pullRequests, "route").map((pr) => pr.number)).toStrictEqual([261, 12])
  })
})

const command = (trigger: "/" | "$", name: string, builtin?: true) => ({
  trigger,
  name,
  description: "",
  argumentHint: "",
  ...(builtin && { builtin }),
})

describe("leadingSkill", () => {
  const commands = [command("/", "compact", true), command("/", "kalan-mode"), command("$", "verify-hinacode")]

  test("finds the skill whose token and a space start the text", () => {
    expect(leadingSkill("/kalan-mode fix it", commands)).toStrictEqual({
      command: command("/", "kalan-mode"),
      token: "/kalan-mode ",
    })
    expect(leadingSkill("$verify-hinacode ", commands)?.token).toBe("$verify-hinacode ")
  })

  test("ignores a skill still being typed, one later in the text, and the agent's own commands", () => {
    expect(leadingSkill("/kalan-mode", commands)).toBeNull()
    expect(leadingSkill("/kalan-mode\nfix it", commands)).toBeNull()
    expect(leadingSkill("use /kalan-mode now", commands)).toBeNull()
    expect(leadingSkill("/kalan-modes ", commands)).toBeNull()
    expect(leadingSkill("/compact now", commands)).toBeNull()
  })
})

describe("matchFiles", () => {
  const files = ["src/main/ipc.ts", "src/renderer/lib/rpc.ts", "docs/ipc-notes.md", "README.md"]

  test("ranks file names starting with the query, then names containing it, then paths containing it", () => {
    expect(matchFiles(files, "ipc")).toStrictEqual(["src/main/ipc.ts", "docs/ipc-notes.md"])
    expect(matchFiles(files, "rpc")).toStrictEqual(["src/renderer/lib/rpc.ts"])
    expect(matchFiles(files, "renderer/")).toStrictEqual(["src/renderer/lib/rpc.ts"])
  })

  test("lists the shortest paths first for an empty query", () => {
    expect(matchFiles(files, "").at(0)).toBe("README.md")
  })
})

describe("matchThreads", () => {
  const threads = [
    { id: "a", title: "Refactor login form" },
    { id: "b", title: "Login flaky test" },
    { id: "c", title: "Docs" },
  ]

  test("ranks titles starting with the query before titles containing it, ignoring case", () => {
    expect(matchThreads(threads, "login").map((thread) => thread.id)).toStrictEqual(["b", "a"])
  })

  test("keeps the given order for an empty query", () => {
    expect(matchThreads(threads, "").map((thread) => thread.id)).toStrictEqual(["a", "b", "c"])
  })
})

const session = (id: string, title: string | null): TerminalSession => ({
  id,
  threadId: "t-1",
  cwd: "/repo",
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  title,
  command: null,
  lastExitCode: null,
})

describe("suggestionsFor", () => {
  test("lists a command once when the agent reports it from several places", () => {
    const commands = [command("$", "animate"), command("$", "animation-vocabulary"), command("$", "animate")]
    const completion = { trigger: "$" as const, query: "anim", start: 0, end: 5 }
    expect(
      suggestionsFor(completion, commands, [], { sameMachine: [], otherMachines: [] }, [], [], []).map(
        (suggestion) => suggestion.insert,
      ),
    ).toStrictEqual(["$animate", "$animation-vocabulary"])
  })

  test("lists the thread's terminals by label after threads and before files", () => {
    const terminals = [
      { session: session("term-1", null), label: "Terminal 1" },
      { session: session("term-2", "pnpm dev"), label: "pnpm dev" },
    ]
    const suggest = (text: string) =>
      suggestionsFor(
        completionAt(text, text.length)!,
        [],
        ["src/terminal.ts"],
        { sameMachine: [], otherMachines: [] },
        terminals,
        [],
        [],
      ).map((suggestion) => suggestion.insert)
    expect(suggest("@term")).toStrictEqual(["@terminal:term-1", "@src/terminal.ts"])
    expect(suggest("@dev")).toStrictEqual(["@terminal:term-2"])
    expect(suggest("@")).toStrictEqual(["@terminal:term-1", "@terminal:term-2", "@src/terminal.ts"])
  })
})

describe("endsWithClosedFence", () => {
  test("is true only when the last line closes a fence", () => {
    expect(endsWithClosedFence("look\n```json\n{}\n```")).toBe(true)
    expect(endsWithClosedFence("```\na\n```\n")).toBe(false)
    expect(endsWithClosedFence("```json\n{}")).toBe(false)
    expect(endsWithClosedFence("```")).toBe(false)
    expect(endsWithClosedFence("```\na\n```\n```")).toBe(false)
  })
})
