import { expect, test } from "vitest"
import { isNewArtifact } from "./seenArtifacts.ts"

const since = "2026-12-01T00:00:00.000Z"
const artifact = { id: "a", version: 2, updatedAt: "2026-12-02T00:00:00.000Z" }

test("an artifact is new until its version has been opened", () => {
  expect(isNewArtifact(artifact, { since, versions: {} })).toBe(true)
  expect(isNewArtifact(artifact, { since, versions: { a: 1 } })).toBe(true)
  expect(isNewArtifact(artifact, { since, versions: { a: 2 } })).toBe(false)
})

test("artifacts from before HinaCode kept track are not new", () => {
  expect(isNewArtifact({ ...artifact, updatedAt: "2026-11-30T00:00:00.000Z" }, { since, versions: {} })).toBe(false)
})
