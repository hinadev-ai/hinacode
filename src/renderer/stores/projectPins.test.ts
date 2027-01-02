import { beforeEach, expect, test } from "vitest"
import { selectPins, storedPins, useProjectPins } from "./projectPins.ts"

const script = { kind: "artifact", key: ":script" } as const
const brief = { kind: "file", path: "/work/brief.pdf" } as const
const pins = () => selectPins("studio")(useProjectPins.getState())

beforeEach(() => useProjectPins.setState({ byProject: {} }))

test("pins keep their order, and the same item is pinned once", () => {
  const { pin, unpin } = useProjectPins.getState()
  pin("studio", [brief, script])
  pin("studio", [brief])
  pin("other", [brief])
  expect(pins()).toStrictEqual([brief, script])
  unpin("studio", brief)
  expect(pins()).toStrictEqual([script])
  expect(selectPins("other")(useProjectPins.getState())).toStrictEqual([brief])
})

test("only the stored pins that do not decode are dropped", () => {
  expect(storedPins({ studio: [script] })).toStrictEqual({ studio: [script] })
  expect(storedPins({ studio: [{ kind: "folder" }, script], other: [brief] })).toStrictEqual({
    studio: [script],
    other: [brief],
  })
  expect(storedPins("junk")).toStrictEqual({})
})
