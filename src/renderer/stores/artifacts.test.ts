import { beforeEach, expect, test, vi } from "vitest"

const windowRole = vi.hoisted(() => ({ kind: "main" }))
vi.hoisted(() => {
  const storage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }
  vi.stubGlobal("localStorage", storage)
  vi.stubGlobal("window", { location: { search: "" }, localStorage: storage, addEventListener: () => undefined })
})
vi.mock("../lib/windowEntry.ts", () => ({ windowRole, windowEntry: null }))
vi.mock("../lib/panelLayout.ts", () => ({
  getPanelLayout: () => "wide",
  threadFitsBeside: () => true,
  usePanelLayout: () => "wide",
}))

const { openArtifact, useArtifacts } = await import("./artifacts.ts")
const { useProjectPanels } = await import("./projectPanels.ts")
const { useUi } = await import("./ui.ts")

beforeEach(() => {
  windowRole.kind = "main"
  useProjectPanels.setState({ panels: {}, hostId: "project", floating: null, lastFloating: null })
  useArtifacts.setState({ selected: {} })
})

test("an artifact on a project's page floats beside the thread that made it", () => {
  openArtifact("project", "script", "film")
  expect(useProjectPanels.getState().floating).toStrictEqual({ artifactId: "script", threadId: "film" })
})

test("a project's own window opens it in the side panel, because it cannot keep a reply typed there", () => {
  windowRole.kind = "thread"
  openArtifact("project", "script", "film")
  expect(useProjectPanels.getState().floating).toBeNull()
  expect(useArtifacts.getState().selected["project"]).toBe("script")
  expect(useUi.getState().sidePanelViews["project"]).toBe("artifacts")
})
