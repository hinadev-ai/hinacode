import { describe, expect, test } from "vitest"
import { expandArtifactSkill } from "./artifactSkills.ts"
import { DOCUMENT_TEMPLATES } from "./documentTemplates.ts"

const titlesOutsideFences = (markdown: string) => {
  let inFence = false
  return markdown.split("\n").filter((line) => {
    if (line.startsWith("```")) inFence = !inFence
    return !inFence && line.startsWith("# ")
  })
}

describe("expandArtifactSkill", () => {
  test("offers every template to the document skill and none to the writing skill", () => {
    const doc = expandArtifactSkill("/artifact:doc x")
    const writing = expandArtifactSkill("/artifact:writing x")
    for (const { id } of DOCUMENT_TEMPLATES) {
      expect(doc).toContain(`(\`${id}\`)`)
      expect(writing).not.toContain(`(\`${id}\`)`)
    }
  })
})

describe("DOCUMENT_TEMPLATES", () => {
  test("have unique ids and one title each, outside code fences", () => {
    expect(new Set(DOCUMENT_TEMPLATES.map((template) => template.id)).size).toBe(DOCUMENT_TEMPLATES.length)
    for (const { id, markdown } of DOCUMENT_TEMPLATES) {
      expect(titlesOutsideFences(markdown), id).toHaveLength(1)
      expect(markdown.startsWith("# "), id).toBe(true)
    }
  })

  test("never close the fence the skill wraps them in", () => {
    for (const { id, markdown } of DOCUMENT_TEMPLATES) expect(markdown, id).not.toContain("~~~")
  })
})
