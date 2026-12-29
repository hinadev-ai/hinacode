import type { Project, Thread } from "@shared/domain.ts"
import { describe, expect, it } from "vitest"
import { baseName, defaultCloneFolder, projectIcon, projectsByActivity } from "./projects"

const project = (id: string, rootPath: string, createdAt: string, kind: Project["kind"] = "folder") =>
  ({ id, rootPath, createdAt, kind }) as unknown as Project
const thread = (projectId: string, updatedAt: string) => ({ projectId, updatedAt }) as unknown as Thread

describe("baseName", () => {
  it("names the last folder", () => {
    expect(baseName("/Users/me/code/app")).toBe("app")
    expect(baseName("~/code/app")).toBe("app")
  })

  it("ignores trailing slashes and spaces", () => {
    expect(baseName("~/code/app/")).toBe("app")
    expect(baseName(" /srv/app// ")).toBe("app")
  })

  it("keeps a bare home folder", () => {
    expect(baseName("~")).toBe("~")
    expect(baseName("")).toBe("")
  })
})

describe("defaultCloneFolder", () => {
  it("puts the clone next to the newest project", () => {
    const projects = [
      project("old", "/Users/me/work/old", "2026-01-01T00:00:00.000Z"),
      project("new", "/Users/me/code/new/", "2026-02-01T00:00:00.000Z"),
    ]
    expect(defaultCloneFolder(projects, "repo")).toBe("/Users/me/code/repo")
  })

  it("keeps a ~ parent", () => {
    expect(defaultCloneFolder([project("a", "~/src/a", "2026-01-01T00:00:00.000Z")], "repo")).toBe("~/src/repo")
  })

  it("falls back to ~/code without projects", () => {
    expect(defaultCloneFolder([], "repo")).toBe("~/code/repo")
  })

  it("skips bots and chats, which live in the app's data folder", () => {
    const projects = [
      project("app", "/Users/me/code/app", "2026-01-01T00:00:00.000Z"),
      project("bot", "/Users/me/.hinacode/bots/0b7c", "2026-02-01T00:00:00.000Z", "bot"),
      project("chats", "/Users/me/.hinacode/chats", "2026-03-01T00:00:00.000Z", "chats"),
    ]
    expect(defaultCloneFolder(projects, "repo")).toBe("/Users/me/code/repo")
    expect(defaultCloneFolder(projects.slice(1), "repo")).toBe("~/code/repo")
  })
})

describe("projectsByActivity", () => {
  it("orders by the newest thread, else when the project was added", () => {
    const projects = [
      project("quiet", "/a", "2026-01-01T00:00:00.000Z"),
      project("busy", "/b", "2026-01-01T00:00:00.000Z"),
      project("fresh", "/c", "2026-03-01T00:00:00.000Z"),
    ]
    const threads = [
      thread("busy", "2026-02-01T00:00:00.000Z"),
      thread("busy", "2026-04-01T00:00:00.000Z"),
      thread("quiet", "2026-01-02T00:00:00.000Z"),
    ]
    expect(projectsByActivity(projects, threads).map((each) => each.id)).toEqual(["busy", "fresh", "quiet"])
  })
})

describe("projectIcon", () => {
  it("shows a project's choice, and the usual icon without one or for an id it does not know", () => {
    expect(projectIcon({ kind: "bot", icon: "coin" })).toBe("Coin")
    expect(projectIcon({ kind: "bot", icon: null })).toBe("Stack")
    expect(projectIcon({ kind: "bot" })).toBe("Stack")
    expect(projectIcon({ kind: "bot", icon: "hologram" })).toBe("Stack")
    expect(projectIcon({ kind: "folder", icon: "coin" })).toBe("Folder")
  })
})
