import { beforeEach, describe, expect, test, vi } from "vitest"
import type { Thread } from "../../shared/domain.ts"

vi.hoisted(() => {
  const stored = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  vi.stubGlobal("window", {
    location: { search: "" },
    addEventListener: () => undefined,
    localStorage: globalThis.localStorage,
  })
})
vi.mock("./rpc.ts", () => ({ callPromise: vi.fn(async () => undefined) }))

const { moveDraftTo } = await import("./startThread.ts")
const { selectProjectPanel, useProjectPanels } = await import("../stores/projectPanels.ts")

const draft = (id: string) => ({ id, status: "draft", scheduled: [] }) as unknown as Thread

beforeEach(() => useProjectPanels.setState({ panels: {}, hostId: null, focusedThreadId: null }))

describe("a draft that gets a new thread", () => {
  test("stays beside the project it is open in", async () => {
    const navigate = vi.fn()
    useProjectPanels.getState().visit("project")
    useProjectPanels.getState().openThread("project", "old")
    await moveDraftTo(draft("old"), draft("new"), navigate)
    expect(navigate).not.toHaveBeenCalled()
    expect(selectProjectPanel("project")(useProjectPanels.getState()).threadId).toBe("new")
  })

  test("replaces the page when it has the page", async () => {
    const navigate = vi.fn()
    await moveDraftTo(draft("old"), draft("new"), navigate)
    expect(navigate).toHaveBeenCalledWith({ to: "/thread/$threadId", params: { threadId: "new" }, replace: true })
  })
})
