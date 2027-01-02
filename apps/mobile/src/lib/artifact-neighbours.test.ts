import type { Artifact } from "@shared/artifact.ts"
import { expect, it } from "vitest"
import { artifactNeighbours, newestByThread } from "./artifact-neighbours"

const artifact = (id: string, day: number, fields: Partial<Artifact> = {}) =>
  ({ id, threadId: "t1", createdAt: `2026-01-0${day}`, updatedAt: `2026-01-0${day}`, ...fields }) as Artifact
const around = (listed: readonly Artifact[], id: string) => {
  const { previous, next, position, count } = artifactNeighbours(listed, "t1", id)
  return [previous?.id, next?.id, position, count]
}

it("steps through one thread's artifacts in the order they were made", () => {
  const listed = [artifact("c", 3), artifact("other", 2, { threadId: "t2" }), artifact("a", 1), artifact("b", 2)]
  expect(around(listed, "a")).toEqual([undefined, "b", 1, 3])
  expect(around(listed, "b")).toEqual(["a", "c", 2, 3])
  expect(around(listed, "c")).toEqual(["b", undefined, 3, 3])
})

it("keeps its place when a live turn publishes a new version", () => {
  const listed = [artifact("a", 1, { updatedAt: "2026-01-09" }), artifact("b", 2)]
  expect(around(listed, "a")).toEqual([undefined, "b", 1, 2])
})

it("offers nothing for an artifact that is gone", () => {
  expect(around([artifact("a", 1)], "gone")).toEqual([undefined, undefined, 0, 1])
})

it("shows each thread's most recently changed artifact", () => {
  const newest = newestByThread([
    artifact("a", 1, { updatedAt: "2026-01-09" }),
    artifact("b", 2),
    artifact("other", 3, { threadId: "t2" }),
    { ...artifact("loose", 4), threadId: undefined } as unknown as Artifact,
  ])
  expect([...newest].map(([threadId, { id }]) => [threadId, id])).toEqual([
    ["t1", "a"],
    ["t2", "other"],
  ])
})
