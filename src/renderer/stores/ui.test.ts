import { describe, expect, test } from "@effect/vitest"
import { vi } from "vitest"
import { selectProjectPanel, useProjectPanels } from "./projectPanels.ts"
import { selectSidePanelView, shownPanelView, useUi } from "./ui.ts"

vi.hoisted(() => {
  const values = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  })
  vi.stubGlobal("window", { innerWidth: 1500 })
  vi.stubGlobal("document", { documentElement: {}, querySelector: () => null })
  vi.stubGlobal("getComputedStyle", () => ({ fontSize: "16px" }))
})

const viewOf = (threadId: string) => selectSidePanelView(threadId)(useUi.getState())

describe("side panel views", () => {
  test("a thread opened for the first time shows the view picked last", () => {
    useUi.getState().showView("a", "files")
    expect(viewOf("new")).toBe("files")
  })

  test("a new thread does not open on another thread's browser", () => {
    useUi.getState().showView("a", "changes")
    useUi.getState().showView("a", "browser")
    expect(viewOf("new")).toBe("changes")
    expect(viewOf("a")).toBe("browser")
  })
})

describe("side panel views of a thread open beside its project", () => {
  test("open in the project's panel, and leave the thread's own page alone", () => {
    const leave = useProjectPanels.getState().visit("project")
    useProjectPanels.getState().openThread("project", "worker")
    useUi.getState().showView("project", "context")

    useUi.getState().toggleView("worker", "changes")
    expect(viewOf("project")).toBe("bot")
    expect(shownPanelView("worker")).toBe("changes")
    expect(useUi.getState().sidePanelViews["worker"]).toBeUndefined()

    useUi.getState().toggleView("worker", "changes")
    expect(shownPanelView("worker")).toBeNull()
    expect(selectProjectPanel("project")(useProjectPanels.getState()).threadViews).toStrictEqual(["changes"])

    leave()
    useUi.getState().showView("worker", "files")
    expect(viewOf("worker")).toBe("files")
  })
})
