import type { AgentCommand } from "@shared/agent.ts"
import { describe, expect, it } from "vitest"
import { composerDecorations, composerSpans, draftPreview, formatSelection, keepMentionsWhole, keepSkillWhole } from "./composer-text"

const commands: AgentCommand[] = [
  { trigger: "/", name: "triage-issue", description: "", argumentHint: "", scope: "project" },
  { trigger: "/", name: "compact", description: "", argumentHint: "", builtin: true },
]
const known = {
  commands: new Set(["/triage-issue", "/compact"]),
  files: new Set(["src/login.ts"]),
  threads: new Set<string>(),
  terminals: new Set<string>(),
  artifacts: new Set<string>(),
}
const noLabels = new Map<string, string>()

describe("composerSpans", () => {
  it("marks a leading skill, known mentions and code, and keeps every character", () => {
    const text = "/triage-issue the login fails, see @src/login.ts and `npm test`\n```\nnpm test\n```"
    const spans = composerSpans(text, commands, known)
    expect(spans.map((span) => span.text).join("")).toBe(text)
    expect(spans.filter((span) => span.kind !== "text")).toEqual([
      { kind: "skill", text: "/triage-issue" },
      { kind: "mention", text: "@src/login.ts" },
      { kind: "code", text: "`npm test`" },
      { kind: "code", text: "```\nnpm test\n```" },
    ])
  })

  it("leaves a built-in command and a skill that does not start the message as commands", () => {
    expect(composerSpans("/compact now", commands, known)[0]).toEqual({ kind: "command", text: "/compact" })
    expect(composerSpans("run /triage-issue", commands, known).at(-1)).toEqual({
      kind: "command",
      text: "/triage-issue",
    })
  })
})

describe("keepSkillWhole", () => {
  const before = "/triage-issue the login test"

  it("removes the whole skill when a deletion cuts into it, and keeps the text", () => {
    expect(keepSkillWhole(before, "/triage-issuethe login test", commands)).toBe("the login test")
    expect(keepSkillWhole(before, "/triage-isse the login test", commands)).toBe("the login test")
    expect(keepSkillWhole(before, "/triage-ogin test", commands)).toBe("ogin test")
  })

  it("leaves other edits alone", () => {
    expect(keepSkillWhole(before, "/triage-issue the login", commands)).toBe("/triage-issue the login")
    expect(keepSkillWhole(before, "/triage-issuex the login test", commands)).toBe("/triage-issuex the login test")
    expect(keepSkillWhole("/compact now", "/compac now", commands)).toBe("/compac now")
    expect(keepSkillWhole(before, "", commands)).toBe("")
  })
})

describe("composerDecorations", () => {
  it("draws commands and skills as chips with the desktop's icon, over the same offsets as the text", () => {
    const text = "/triage-issue run /compact on @src/login.ts and `npm test`"
    expect(composerDecorations(text, commands, known, noLabels)).toEqual([
      { kind: "chip", start: 0, end: 13, icon: "skill" },
      { kind: "chip", start: 18, end: 26, icon: "slash" },
      { kind: "token", start: 30, end: 43 },
      { kind: "code", start: 48, end: 58 },
    ])
  })
})

describe("a secret mention", () => {
  const text = "deploy with @secret:OPENAI_API_KEY now"
  const decorations = composerDecorations(text, commands, known, noLabels)

  it("is a chip labelled with the secret's name", () => {
    expect(decorations).toEqual([
      { kind: "mention", start: 12, end: 34, icon: "secret", label: "OPENAI_API_KEY" },
    ])
  })

  it("is deleted whole", () => {
    expect(keepMentionsWhole(text, "deploy with @secret:OPENAI_API_KE now", decorations)).toBe("deploy with  now")
  })
})

describe("composerDecorations for prose", () => {
  const kinds = (text: string) =>
    composerDecorations(text, commands, known, noLabels).map((d) => `${d.kind}:${text.slice(d.start, d.end)}`)

  it("bolds between muted markers", () => {
    expect(kinds("a **big** deal")).toEqual(["muted:**", "strong:big", "muted:**"])
  })

  it("mutes a quote's marker", () => {
    expect(kinds("> said **so**")).toEqual(["muted:> ", "muted:**", "strong:so", "muted:**"])
  })

  it("italicizes *emphasis* but leaves multiplication, a_b and *args alone", () => {
    expect(kinds("an *odd* one")).toEqual(["muted:*", "emphasis:odd", "muted:*"])
    expect(kinds("a * b * c and a_b and f(*args, **kw)")).toEqual([])
  })

  it("tints a Markdown link's label and a bare URL, without trailing punctuation", () => {
    expect(kinds("see [the docs](https://x.dev/a) or https://x.dev/b.")).toEqual([
      "muted:[",
      "link:the docs",
      "muted:](https://x.dev/a)",
      "link:https://x.dev/b",
    ])
  })
})

describe("formatSelection", () => {
  it("wraps a selection in bold markers and keeps it selected", () => {
    expect(formatSelection("make it bold", { start: 8, end: 12 }, "strong")).toEqual({
      text: "make it **bold**",
      selection: { start: 10, end: 14 },
    })
  })

  it("unwraps a selection that already has the markers", () => {
    expect(formatSelection("make it **bold**", { start: 10, end: 14 }, "strong")).toEqual({
      text: "make it bold",
      selection: { start: 8, end: 12 },
    })
    expect(formatSelection("an *odd* one", { start: 4, end: 7 }, "emphasis")).toEqual({
      text: "an odd one",
      selection: { start: 3, end: 6 },
    })
  })

  it("does not take bold markers for italic ones", () => {
    expect(formatSelection("**x**", { start: 2, end: 3 }, "emphasis").text).toBe("***x***")
  })

  it("makes the selection a link label and puts the caret where the URL goes", () => {
    expect(formatSelection("read the docs", { start: 5, end: 13 }, "link")).toEqual({
      text: "read [the docs]()",
      selection: { start: 16, end: 16 },
    })
  })
})

describe("draftPreview", () => {
  it("puts a draft of several lines on one", () => {
    expect(draftPreview("Check the tax\n\n  - and the total\n", [])).toBe("Check the tax - and the total")
  })

  it("shows a mention by the name the editor shows", () => {
    const mention = { kind: "mention", start: 13, end: 25, icon: "thread", label: "Fix the cart" } as const
    expect(draftPreview("Compare with @thread:cart first", [mention])).toBe("Compare with Fix the cart first")
  })
})
