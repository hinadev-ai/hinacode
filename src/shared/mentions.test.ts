import { describe, expect, test } from "@effect/vitest"
import { completionAt, suggestionsFor } from "./composerSyntax.ts"
import type { Project, Thread } from "./domain.ts"
import type { Artifact } from "./artifact.ts"
import {
  artifactMention,
  MENTION,
  mentionableArtifacts,
  mentionableThreads,
  parseMention,
  SECRET_NAME,
  secretMention,
  terminalMention,
  threadMention,
} from "./mentions.ts"

const thread = (id: string, patch: Partial<Thread>): Thread => ({
  id,
  projectId: "desktop-hinacode",
  worktreeId: null,
  title: id,
  provider: "claude",
  model: "m",
  effort: null,
  fastMode: false,
  accessMode: "auto",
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
  turnEndedAt: null,
  snoozedUntil: null,
  queue: [],
  scheduled: [],
  createdBy: "user",
  createdAt: "2026-10-14T00:00:00.000Z",
  updatedAt: "2026-10-14T00:00:00.000Z",
  ...patch,
})

const projects: ReadonlyArray<Pick<Project, "id" | "environmentId" | "repository">> = [
  { id: "desktop-hinacode", repository: "hinadev-ai/hinacode" },
  { id: "desktop-site", repository: "hinadev-ai/site" },
  { id: "desktop-clone", repository: "hinadev-ai/hinacode" },
  { id: "cloud-hinacode", environmentId: "cloud", repository: "hinadev-ai/hinacode" },
  { id: "cloud-site", environmentId: "cloud", repository: "hinadev-ai/site" },
]

const threads = [
  thread("composing", {}),
  thread("cloud-login", { projectId: "cloud-hinacode", title: "Login on the cloud" }),
  thread("desktop-login", { projectId: "desktop-hinacode", title: "Fix login", sortIndex: 1 }),
  thread("desktop-docs", { projectId: "desktop-hinacode", title: "Docs" }),
  thread("archived", { projectId: "cloud-hinacode", status: "archived" }),
  thread("other-repository", { projectId: "cloud-site" }),
  thread("second-clone", { projectId: "desktop-clone" }),
]

const ids = (list: ReadonlyArray<Thread>) => list.map((each) => each.id)

describe("mentionableThreads", () => {
  test("offers threads of the same repository on every machine, the composing thread's machine first", () => {
    const mentionable = mentionableThreads(threads[0]!, threads, projects)
    expect(ids(mentionable.sameMachine)).toStrictEqual(["desktop-docs", "desktop-login"])
    expect(ids(mentionable.otherMachines)).toStrictEqual(["cloud-login"])
  })

  test("leaves out another clone of the repository on the same machine, which read_thread refuses", () => {
    const mentionable = mentionableThreads(threads[0]!, threads, projects)
    expect(ids([...mentionable.sameMachine, ...mentionable.otherMachines])).not.toContain("second-clone")
  })

  test("treats the composing thread's machine as the same machine when it runs on a cloud", () => {
    const mentionable = mentionableThreads(threads[1]!, threads, projects)
    expect(ids(mentionable.sameMachine)).toStrictEqual([])
    expect(ids(mentionable.otherMachines)).toStrictEqual(["composing", "desktop-docs", "second-clone", "desktop-login"])
  })

  test("offers only its own project's threads before projects load", () => {
    const mentionable = mentionableThreads(threads[0]!, threads, [])
    expect(ids(mentionable.sameMachine)).toStrictEqual(["desktop-docs", "desktop-login"])
    expect(ids(mentionable.otherMachines)).toStrictEqual([])
  })
})

test("suggests same-machine threads before other machines' threads, even when a remote title matches better", () => {
  const suggestions = suggestionsFor(
    completionAt("@login", 6)!,
    [],
    [],
    mentionableThreads(threads[0]!, threads, projects),
    [],
    [],
    [],
  )
  expect(suggestions.map((suggestion) => suggestion.insert)).toStrictEqual([
    "@thread:desktop-login",
    "@thread:cloud-login",
  ])
})

describe("parseMention", () => {
  test("reads the kind and id of a whole thread or terminal token", () => {
    expect(parseMention(threadMention("t-1"))).toStrictEqual({ kind: "thread", id: "t-1" })
    const terminalId = "0f6c2b4e-9a51-4c7e-8d3f-2b1a0e9c7d55"
    expect(parseMention(terminalMention(terminalId))).toStrictEqual({ kind: "terminal", id: terminalId })
    expect(parseMention("@src/main.ts")).toBeNull()
    expect(parseMention("@terminal:t-1.")).toBeNull()
    expect(parseMention(artifactMention("k3x9q2m7a1bz"))).toStrictEqual({ kind: "artifact", id: "k3x9q2m7a1bz" })
    expect(parseMention(secretMention("OPENAI_API_KEY"))).toStrictEqual({ kind: "secret", id: "OPENAI_API_KEY" })
  })

  test("SECRET_NAME takes names the mention can carry whole", () => {
    for (const name of ["OPENAI_API_KEY", "stripe-live", "a", "K".repeat(64)]) {
      expect(SECRET_NAME.test(name)).toBe(true)
      expect(parseMention(secretMention(name))?.id).toBe(name)
    }
    for (const name of ["", "_KEY", "has space", "demo.token", "K".repeat(65)])
      expect(SECRET_NAME.test(name)).toBe(false)
  })

  test("MENTION finds both kinds in running text", () => {
    const text = "compare @thread:t-1 with @terminal:abc-2, then fix @artifact:k3x9q2m7a1bz."
    expect([...text.matchAll(MENTION)].map((match) => match[0])).toStrictEqual([
      "@thread:t-1",
      "@terminal:abc-2",
      "@artifact:k3x9q2m7a1bz",
    ])
  })
})

const artifact = (id: string, patch: Partial<Artifact>): Artifact => ({
  id,
  title: id,
  entry: "index.html",
  version: 1,
  files: [],
  createdAt: "2026-10-14T00:00:00.000Z",
  updatedAt: "2026-10-14T00:00:00.000Z",
  ...patch,
})

const artifacts = [
  artifact("other-thread-report", { threadId: "desktop-docs", title: "Bundle report" }),
  artifact("own-plan", { threadId: "composing", kind: "document", title: "Login plan" }),
  artifact("cloud-chart", { threadId: "cloud-login", environmentId: "cloud", title: "Login chart" }),
]

describe("mentionableArtifacts", () => {
  test("offers the artifacts on the thread's machine, its own first, because read_artifact reads only that store", () => {
    expect(mentionableArtifacts(threads[0]!, artifacts, projects).map((each) => each.id)).toStrictEqual([
      "own-plan",
      "other-thread-report",
    ])
    expect(mentionableArtifacts(threads[1]!, artifacts, projects).map((each) => each.id)).toStrictEqual(["cloud-chart"])
  })

  test("offers none before projects load, when the thread's machine is unknown", () => {
    expect(mentionableArtifacts(threads[0]!, artifacts, [])).toStrictEqual([])
  })
})

test("suggests artifacts by title after terminals and before files", () => {
  const suggestions = suggestionsFor(
    completionAt("@login", 6)!,
    [],
    ["src/login.ts"],
    { sameMachine: [], otherMachines: [] },
    [],
    mentionableArtifacts(threads[0]!, artifacts, projects),
    [],
  )
  expect(suggestions.map((suggestion) => suggestion.insert)).toStrictEqual(["@artifact:own-plan", "@src/login.ts"])
})
