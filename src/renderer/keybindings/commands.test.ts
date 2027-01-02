import { describe, expect, test } from "@effect/vitest"
import { beforeEach, vi } from "vitest"
import { defaultSettings, type Project, type Thread } from "../../shared/domain.ts"
import { allEnvironments } from "../../shared/environmentFilter.ts"
import type { Cloud } from "../lib/environments.ts"
import { useThreads } from "../stores/threads.ts"
import { useUi } from "../stores/ui.ts"
import { type CommandContext, commands, conflictsOf, isCommandAvailable, resolveKeymap, whenHolds } from "./commands.ts"

vi.hoisted(() => {
  const values = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
})

describe("resolveKeymap", () => {
  test("loads overrides saved in the lowercase form used before TanStack Hotkeys", () => {
    const keymap = resolveKeymap({ "sidebar.toggle": "mod+shift+k", "thread.next": "alt+shift+1" })
    expect(keymap["sidebar.toggle"]).toBe("Mod+Shift+K")
    expect(keymap["thread.next"]).toBe("Alt+Shift+1")
  })

  test("keeps recorded physical keys and unbinds what it cannot parse", () => {
    const keymap = resolveKeymap({ "sidebar.toggle": "Mod+Shift+[KeyK]", "thread.new": "", "project.add": "+++" })
    expect(keymap["sidebar.toggle"]).toBe("Mod+Shift+[KeyK]")
    expect(keymap["thread.new"]).toBe("")
    expect(keymap["project.add"]).toBe("")
  })
})

describe("conflictsOf", () => {
  test("a recorded physical key conflicts with a default on the same key", () => {
    const keymap = resolveKeymap({ "thread.new": "Mod+[KeyB]" })
    expect(conflictsOf(keymap, "thread.new", defaultSettings.experimental).map((command) => command.id)).toStrictEqual([
      "sidebar.toggle",
    ])
    expect(
      conflictsOf(keymap, "sidebar.toggle", defaultSettings.experimental).map((command) => command.id),
    ).toStrictEqual(["thread.new"])
  })

  test("unbound commands conflict with nothing", () => {
    const keymap = resolveKeymap({ "thread.new": "", "project.add": "" })
    expect(conflictsOf(keymap, "thread.new", defaultSettings.experimental)).toStrictEqual([])
  })

  test("a command behind a setting conflicts only while that setting is on", () => {
    vi.stubGlobal("window", { hinacode: { runtime: { kind: "desktop" } } })
    const dictate = commands.find(({ id }) => id === "composer.dictate")!
    const keymap = resolveKeymap({ "thread.new": dictate.defaultKeys })
    const conflictsWith = (dictation: boolean) =>
      conflictsOf(keymap, "thread.new", { ...defaultSettings.experimental, dictation }).map(({ id }) => id)
    expect(conflictsWith(false)).toStrictEqual([])
    expect(conflictsWith(true)).toStrictEqual(["composer.dictate"])
    vi.stubGlobal("window", undefined)
  })
})

describe("isCommandAvailable", () => {
  test("dictation is listed in the desktop app and not in a browser, which has no speech engine", () => {
    const dictate = commands.find(({ id }) => id === "composer.dictate")!
    const experimental = { ...defaultSettings.experimental, dictation: true }
    vi.stubGlobal("window", { hinacode: { runtime: { kind: "desktop" } } })
    expect(isCommandAvailable(dictate, experimental)).toBe(true)
    vi.stubGlobal("window", { hinacode: { runtime: { kind: "web" } } })
    expect(isCommandAvailable(dictate, experimental)).toBe(false)
    vi.stubGlobal("window", undefined)
  })
})

describe("whenHolds", () => {
  test("a negated key holds only while the key is false", () => {
    expect(whenHolds("!terminalFocus", { terminalFocus: false })).toBe(true)
    expect(whenHolds("!terminalFocus", { terminalFocus: true })).toBe(false)
  })

  test("a plain key holds only while the key is true", () => {
    expect(whenHolds("terminalFocus", { terminalFocus: true })).toBe(true)
    expect(whenHolds("terminalFocus", { terminalFocus: false })).toBe(false)
  })

  test("no clause holds everywhere", () => {
    expect(whenHolds(undefined, { terminalFocus: true })).toBe(true)
  })
})

describe("next and previous thread", () => {
  const at = "2026-12-01T00:00:00.000Z"
  const project = (id: string, patch: Partial<Project> = {}): Project => ({
    id,
    name: id,
    rootPath: `/${id}`,
    setupScript: null,
    linearReview: false,
    folderIds: [],
    kind: "bot",
    actions: [],
    createdAt: at,
    updatedAt: at,
    ...patch,
  })
  const thread = (id: string, projectId: string, patch: Partial<Thread> = {}): Thread => ({
    id,
    projectId,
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
    createdAt: at,
    updatedAt: at,
    ...patch,
  })
  const pinnedOn = (day: number) => ({ pinnedAt: `2026-12-0${day}T00:00:00.000Z` })
  const byId = (...threads: ReadonlyArray<Thread>) => Object.fromEntries(threads.map((item) => [item.id, item]))

  const projects = [
    project("billing"),
    project("release"),
    project("unpinned"),
    project("fresh"),
    project("remote", { environmentId: "studio" }),
    project("web", { kind: "folder" }),
  ]
  const clouds = [{ id: "studio", name: "Studio", status: "connected" } as Cloud]

  const walk = (id: "thread.next" | "thread.previous", from: string, steps: number) => {
    const command = commands.find((candidate) => candidate.id === id)
    const visited: Array<string> = []
    for (let step = 0; step < steps; step += 1) {
      command?.run({
        threadId: visited.at(-1) ?? from,
        routeThreadId: visited.at(-1) ?? from,
        projects,
        clouds,
        navigate: async ({ params }: { params: { threadId: string } }) => void visited.push(params.threadId),
      } as unknown as CommandContext)
    }
    return visited
  }

  beforeEach(() => {
    useUi.setState({ sidebarEnvironmentFilter: allEnvironments, sidebarProjectIds: [] })
    useThreads.setState({
      sidechats: {},
      byId: byId(
        thread("billing-chat", "billing", pinnedOn(4)),
        thread("release-chat", "release", pinnedOn(1)),
        thread("unpinned-chat", "unpinned"),
        thread("remote-chat", "remote", pinnedOn(5)),
        thread("web-first", "web"),
        thread("web-pinned", "web", { ...pinnedOn(2), sortIndex: 1 }),
      ),
      drafts: byId(thread("fresh-draft", "fresh", { ...pinnedOn(3), status: "draft" })),
    })
  })

  test("follow the Pinned list, then the folders, and skip unpinned projects", () => {
    const next = walk("thread.next", "release-chat", 6)
    expect(next).toStrictEqual([
      "web-pinned",
      "fresh-draft",
      "billing-chat",
      "remote-chat",
      "web-first",
      "release-chat",
    ])
    expect(walk("thread.previous", "release-chat", 6)).toStrictEqual([
      ...next.slice(0, -1).toReversed(),
      "release-chat",
    ])
  })

  test("skip what the machine filter hides", () => {
    useUi.setState({ sidebarEnvironmentFilter: { environmentIds: [null], hideOffline: false } })
    expect(walk("thread.next", "billing-chat", 2)).toStrictEqual(["web-first", "release-chat"])
    useUi.setState({ sidebarEnvironmentFilter: { environmentIds: ["studio"], hideOffline: false } })
    expect(walk("thread.next", "billing-chat", 2)).toStrictEqual(["remote-chat", "remote-chat"])
  })
})
