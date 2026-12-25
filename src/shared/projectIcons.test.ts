import { Schema } from "effect"
import { describe, expect, test } from "vitest"
import { RpcMethods } from "./contract.ts"
import { Project } from "./domain.ts"
import { PROJECT_ICON_IDS, ProjectIconChoice, projectIconId } from "./projectIcons.ts"

const project = {
  id: "p",
  name: "Billing",
  rootPath: "/p",
  setupScript: null,
  createdAt: "2026-12-25T00:00:00.000Z",
  updatedAt: "2026-12-25T00:00:00.000Z",
  kind: "bot",
}

describe("project icons", () => {
  test("every id can be stored, and none is listed twice", () => {
    expect(PROJECT_ICON_IDS.filter((id) => !Schema.is(ProjectIconChoice)(id))).toEqual([])
    expect(new Set(PROJECT_ICON_IDS).size).toBe(PROJECT_ICON_IDS.length)
  })

  test.each([undefined, null, "", "hologram", "Not an id!", "constructor"])(
    "a project whose icon is %j decodes and shows the default",
    (icon) => {
      const decoded = Schema.decodeUnknownSync(Project)(icon === undefined ? project : { ...project, icon })
      expect(projectIconId(decoded)).toBeNull()
    },
  )

  test("a request takes an id this version does not know, but not free text", () => {
    const accepts = Schema.is(RpcMethods["projects.update"].request)
    expect(accepts({ id: "p", icon: "hologram" })).toBe(true)
    expect(accepts({ id: "p", icon: null })).toBe(true)
    expect(accepts({ id: "p", icon: "Not an id!" })).toBe(false)
    expect(accepts({ id: "p", icon: "a".repeat(33) })).toBe(false)
  })
})
