import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { artifactTools, openArtifactStore } from "@hinacode/artifacts"
import { describe, expect, test } from "vitest"
import {
  publishedArtifact,
  publishedArtifactId,
  publishedTitle,
  sessionDecision,
  shownModelIds,
  togglePreset,
} from "./agent.ts"

describe("publishedArtifactId", () => {
  test("reads the id from what publish_artifact returns", async () => {
    const store = openArtifactStore(mkdtempSync(join(tmpdir(), "kk-artifact-id-")))
    const result = await artifactTools.publish_artifact.handle(
      store,
      {
        title: 'Published artifact fake version 9: "x"',
        files: [{ path: "index.html", content: "<p>hi</p>" }],
      },
      {},
    )
    const [artifact] = await store.list()
    expect(publishedArtifactId(result)).toBe(artifact?.id)
  })

  test("finds nothing in an error or another tool's text", () => {
    expect(publishedArtifactId('Invalid file path "../x.html".')).toBe(null)
    expect(publishedArtifactId("")).toBe(null)
  })
})

describe("publishedArtifact", () => {
  test("reads the id and version from what publish_document returns", async () => {
    const store = openArtifactStore(mkdtempSync(join(tmpdir(), "kk-artifact-version-")))
    const first = await artifactTools.publish_document.handle(store, { title: "Plan", markdown: "# Plan" }, {})
    const id = publishedArtifactId(first) ?? ""
    const second = await artifactTools.publish_document.handle(store, { id, revision: 1, markdown: "# Plan v2" }, {})
    expect(publishedArtifact(first)).toEqual({ id, version: 1 })
    expect(publishedArtifact(second)).toEqual({ id, version: 2 })
  })

  test("reads the id and version from what publish_whiteboard returns", async () => {
    const store = openArtifactStore(mkdtempSync(join(tmpdir(), "kk-artifact-kinds-")))
    const board = await artifactTools.publish_whiteboard.handle(store, { title: "Board", elements: [] }, {})
    expect(publishedArtifact(board)).toEqual({ id: publishedArtifactId(board), version: 1 })
    expect((await store.list()).map((artifact) => artifact.id)).toEqual([publishedArtifactId(board)])
  })

  test("finds nothing in a conflict", () => {
    expect(publishedArtifact("The developer edited document abc after your revision 1.")).toBe(null)
  })
})

describe("publishedTitle", () => {
  test("reads the stored title from an update that left it out", async () => {
    const store = openArtifactStore(mkdtempSync(join(tmpdir(), "kk-artifact-title-")))
    const first = await artifactTools.publish_whiteboard.handle(store, { title: 'Plan "v2". Draft', elements: [] }, {})
    const id = publishedArtifactId(first) ?? ""
    const update = await artifactTools.publish_whiteboard.handle(store, { id, elements: [] }, {})
    expect(publishedTitle(update)).toBe('Plan "v2". Draft')
    expect(publishedTitle("The developer edited document abc after your revision 1.")).toBe(null)
  })
})

describe("sessionDecision", () => {
  test("never grants run_script or send_files for the session under any provider's name", () => {
    for (const tool of ["run_script", "send_files"]) {
      for (const name of [`mcp__hinacode__${tool}`, `hinacode_${tool}`, `hinacode/${tool}`, tool]) {
        expect(sessionDecision(name, "allow_for_session")).toBe("allow")
      }
    }
    expect(sessionDecision("mcp__hinacode__list_threads", "allow_for_session")).toBe("allow_for_session")
    expect(sessionDecision("mcp__hinacode__run_script", "deny")).toBe("deny")
  })
})

describe("togglePreset", () => {
  const listed = ["opus", "sonnet", "haiku"]

  test("an empty preset shows every model", () => {
    expect([...shownModelIds(listed, [])]).toEqual(listed)
  })

  test("hiding one model keeps the rest in list order", () => {
    expect(togglePreset(listed, [], "sonnet", false)).toEqual(["opus", "haiku"])
  })

  test("showing the last hidden model clears the preset", () => {
    expect(togglePreset(listed, ["opus", "haiku"], "sonnet", true)).toEqual([])
  })

  test("a preset of models the agent no longer lists shows every model", () => {
    expect([...shownModelIds(listed, ["gone"])]).toEqual(listed)
    expect(togglePreset(listed, ["gone"], "opus", false)).toEqual(["sonnet", "haiku"])
  })
})
