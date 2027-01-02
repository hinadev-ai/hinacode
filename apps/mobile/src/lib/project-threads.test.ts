import type { Project, Thread } from "@shared/domain.ts"
import type { PullRequestAttention } from "@shared/threadStatus.ts"
import { describe, expect, it, vi } from "vitest"
import type { RequestKind } from "./home-summary"

vi.mock("@/lib/connection", async () => ({ call: (await import("@/stores/testing")).fakeCall([]) }))

const { homeGroups } = await import("./home-groups")
const { nextWaiting, placesWithTile, projectPlaces, projectSummaries, projectThreadGroups } = await import("./project-threads")
const { hitsWithinFilter, withinFilter } = await import("./thread-filter")

const project = (id: string, kind: Project["kind"], fields: Partial<Project> = {}) =>
  ({ id, kind, name: id, createdAt: "2026-01-01", ...fields }) as Project

const thread = (id: string, projectId: string, fields: Partial<Thread> = {}) =>
  ({
    id,
    projectId,
    title: id,
    status: "idle",
    sideOf: null,
    createdBy: "user",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-02",
    pinnedAt: null,
    settledAt: null,
    turnEndedAt: null,
    ...fields,
  }) as Thread

const quiet = {
  requests: new Map<string, RequestKind>(),
  unseen: {},
  attentions: new Map<string, PullRequestAttention>(),
}
const projects = [project("folder", "folder"), project("billing", "bot"), project("release", "bot")]
const byBilling = { createdBy: "thread:chat", ownerProjectId: "billing" }
const threads = [
  thread("chat", "billing", { pinnedAt: "2026-01-01" }),
  thread("mine", "folder"),
  thread("waits", "folder", { ...byBilling, status: "awaiting_approval" }),
  thread("works", "folder", { ...byBilling, status: "running" }),
  thread("done", "folder", byBilling),
  thread("settled", "folder", { ...byBilling, settledAt: "2026-01-02" }),
  thread("old", "folder", { ...byBilling, status: "archived" }),
]
const ids = (listed: readonly Thread[]) => listed.map(({ id }) => id)

describe("projectPlaces", () => {
  it("knows a project's conversation, its threads and the user's own", () => {
    const places = projectPlaces(projects, threads)
    expect(places.get("chat")?.id).toBe("billing")
    expect(places.get("works")?.id).toBe("billing")
    expect(places.has("mine")).toBe(false)
  })

  it("asks the thread that started it when an older desktop does not name the project", () => {
    const old = thread("w", "folder", { createdBy: "thread:chat" })
    expect(projectPlaces(projects, [...threads, old]).get("w")?.id).toBe("billing")
  })

  it("leaves a thread in its folder when the phone does not know its project", () => {
    const stray = thread("w", "folder", { createdBy: "thread:gone", ownerProjectId: "gone" })
    expect(projectPlaces(projects, [stray]).has("w")).toBe(false)
  })
})

describe("Home with projects", () => {
  const groups = homeGroups(threads, quiet, projectPlaces(projects, threads))

  it("keeps project threads out of the lists unless they need the user", () => {
    expect(ids(groups.inbox)).toEqual(["waits", "mine"])
    expect(ids(groups.pinned)).toEqual([])
    expect(ids(groups.settled)).toEqual([])
    expect(ids(groups.running)).toEqual(["works"])
  })

  it("sums up each project, the waiting ones first", () => {
    const places = projectPlaces(projects, threads)
    expect(
      projectSummaries([projects[2]!, projects[1]!], threads, places, quiet).map(
        ({ project: { id }, conversation, waiting, working, finished }) => [
          id,
          conversation?.id,
          waiting,
          working,
          finished,
        ],
      ),
    ).toEqual([
      ["billing", "chat", 1, 1, 1],
      ["release", undefined, 0, 0, 0],
    ])
  })
})

describe("placesWithTile", () => {
  const places = projectPlaces(projects, threads)
  const tiled = (listed: readonly Project[], among: readonly Thread[], picked: readonly string[] = []) =>
    placesWithTile(places, projectSummaries(listed, among, places, quiet), picked)

  it("hides a project's threads from the lists only while a tile opens its conversation", () => {
    expect(tiled(projects, threads).has("done")).toBe(true)
    expect(tiled([projects[0]!], threads).has("done")).toBe(false)
    expect(tiled(projects, threads.slice(1)).has("done")).toBe(false)
  })

  it("lists the threads of a project the user picked in the filter", () => {
    expect(tiled(projects, threads, ["billing"]).has("done")).toBe(false)
  })
})

describe("projectThreadGroups", () => {
  it("groups like the desktop's Threads panel", () => {
    const reviewed = thread("reviewed", "folder", byBilling)
    const other = thread("slack", "billing", { createdAt: "2025-01-01" })
    const all = [...threads, reviewed, other]
    const groups = projectThreadGroups("billing", "chat", all, projectPlaces(projects, all), quiet, ({ id }) =>
      id === "reviewed" ? [{ status: "open", checks: "passing", review: null, mergeable: "mergeable" }] : [],
    )
    expect(groups.map(({ id, threads: listed }) => [id, ids(listed)])).toEqual([
      ["needsYou", ["waits"]],
      ["review", ["reviewed"]],
      ["working", ["works"]],
      ["finished", ["done"]],
      ["conversations", ["slack"]],
      ["settled", ["settled"]],
    ])
  })
})

describe("nextWaiting", () => {
  const waiting = (id: string, updatedAt: string) =>
    thread(id, "folder", { ...byBilling, status: "awaiting_approval", updatedAt })
  const all = [
    thread("chat", "billing"),
    waiting("first", "2026-01-09"),
    waiting("second", "2026-01-08"),
    waiting("third", "2026-01-07"),
    thread("answered", "folder", { ...byBilling, status: "running", updatedAt: "2026-01-10" }),
    thread("elsewhere", "folder", { status: "awaiting_approval" }),
  ]
  const after = (openId: string, listed: readonly Thread[] = all) =>
    nextWaiting("billing", openId, listed, projectPlaces(projects, listed), quiet)

  it("walks through every waiting thread in list order and starts over", () => {
    expect(["first", "second", "third"].map((id) => after(id).next?.id)).toEqual(["second", "third", "first"])
  })

  it("starts at the top after an answer, and counts only the others", () => {
    expect(after("answered")).toMatchObject({ next: { id: "first" }, count: 3 })
    expect(after("first").count).toBe(2)
  })

  it("has nothing next when only the open thread waits", () => {
    expect(after("first", all.slice(0, 2))).toEqual({ next: undefined, count: 0 })
  })
})

describe("withinFilter with projects", () => {
  it("leaves out a project's thread whose own server is hidden", () => {
    const spread = [
      project("api", "folder", { environmentId: "cloud" }),
      project("billing", "bot", { environmentId: "studio" }),
    ]
    const remote = thread("remote", "api", byBilling)
    const places = projectPlaces(spread, [remote])
    const filter = { servers: new Set(["studio"]), projectIds: [] }
    expect(withinFilter(filter, spread, [remote], places).threads).toEqual([])
  })

  it("filters message hits by the same rule", () => {
    const places = projectPlaces(projects, threads)
    const hits = [
      { threadId: "works", projectId: "folder" },
      { threadId: "mine", projectId: "folder" },
    ] as unknown as Parameters<typeof hitsWithinFilter>[2]
    expect(hitsWithinFilter({ servers: null, projectIds: ["billing"] }, projects, hits, places)).toEqual([hits[0]])
  })

  it("brings a picked project's threads from their folders, and hides an archived project's", () => {
    const places = projectPlaces(projects, threads)
    const picked = withinFilter({ servers: null, projectIds: ["billing"] }, projects, threads, places)
    expect(ids(picked.threads)).toEqual(["chat", "waits", "works", "done", "settled", "old"])

    const archived = projects.map((each) => (each.id === "billing" ? { ...each, archivedAt: "2026-01-03" } : each))
    const rest = withinFilter({ servers: null, projectIds: [] }, archived, threads, projectPlaces(archived, threads))
    expect(ids(rest.threads)).toEqual(["mine"])
  })
})
