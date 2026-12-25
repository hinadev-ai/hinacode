import { describe, expect, test } from "@effect/vitest"
import type { Project } from "../../shared/domain.ts"
import { pickChats } from "./chats.ts"
import type { Cloud } from "./environments.ts"

const project = (id: string, kind: Project["kind"], environmentId?: string): Project => ({
  id,
  name: id,
  rootPath: `/data/${id}`,
  setupScript: null,
  linearReview: false,
  folderIds: [],
  kind,
  actions: [],
  createdAt: "2026-12-19T00:00:00.000Z",
  updatedAt: "2026-12-19T00:00:00.000Z",
  ...(environmentId === undefined ? {} : { environmentId }),
})

const cloud = (id: string, status: Cloud["status"]) =>
  ({ id, name: id, host: "10.0.0.2", port: 48081, status, lastSeenAt: null }) as Cloud

const clouds = [cloud("gpu", "connected"), cloud("work", "offline")]
const gpu = project("gpu-chats", "chats", "gpu")
const work = project("work-chats", "chats", "work")
const local = project("chats", "chats")

describe("pickChats", () => {
  test("prefers this machine", () => {
    expect(pickChats([gpu, local], clouds, "gpu")).toBe(local)
  })

  test("falls back to the current machine, then any reachable one", () => {
    expect(pickChats([project("other", "chats", "lab"), gpu], [...clouds, cloud("lab", "connected")], "gpu")).toBe(gpu)
    expect(pickChats([work, gpu], clouds)).toBe(gpu)
  })

  test("skips folders, offline machines and machines it has no record of", () => {
    expect(pickChats([project("web", "folder"), work], clouds)).toBeUndefined()
    expect(pickChats([project("gone", "chats", "gone"), gpu], clouds)).toBe(gpu)
  })
})
