import { beforeEach, describe, expect, test, vi } from "vitest"
import type { Project, Thread } from "../../shared/domain.ts"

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

const { moveDraftTo, startThread } = await import("./startThread.ts")
const { callPromise } = await import("./rpc.ts")
const { useThreads } = await import("../stores/threads.ts")
const { selectProjectPanel, useProjectPanels } = await import("../stores/projectPanels.ts")
const { useUi } = await import("../stores/ui.ts")

const draft = (id: string) => ({ id, status: "draft", scheduled: [] }) as unknown as Thread

beforeEach(() => useProjectPanels.setState({ panels: {}, hostId: null, focusedThreadId: null }))

describe("a draft that gets a new thread", () => {
  test("stays beside the project it is open in", async () => {
    const navigate = vi.fn()
    useProjectPanels.getState().visit("project")
    useProjectPanels.getState().openThread("project", "old")
    await moveDraftTo(draft("old"), draft("new"), { isShown: () => true, navigate })
    expect(navigate).not.toHaveBeenCalled()
    expect(selectProjectPanel("project")(useProjectPanels.getState()).threadId).toBe("new")
  })

  test("replaces the page when it has the page", async () => {
    const navigate = vi.fn()
    await moveDraftTo(draft("old"), draft("new"), { isShown: () => true, navigate })
    expect(navigate).toHaveBeenCalledWith({ to: "/thread/$threadId", params: { threadId: "new" }, replace: true })
  })

  test("leaves the page and the focus alone when the user opened another thread meanwhile", async () => {
    const navigate = vi.fn()
    const focusRequests = useUi.getState().composerFocusRequest
    await moveDraftTo(draft("old"), draft("new"), { isShown: () => false, navigate })
    expect(navigate).not.toHaveBeenCalled()
    expect(useUi.getState().composerFocusRequest).toBe(focusRequests)
  })
})

describe("opening a project that has no chat yet", () => {
  test("asks the main process for one", async () => {
    const navigate = vi.fn()
    useThreads.getState().replaceAll([])
    vi.mocked(callPromise).mockResolvedValueOnce({ ...draft("first"), sideOf: null })
    await startThread({ id: "billing", kind: "bot" } as unknown as Project, navigate)
    expect(callPromise).toHaveBeenLastCalledWith("threads.draft", { projectId: "billing" })
    expect(navigate).toHaveBeenCalledWith({ to: "/thread/$threadId", params: { threadId: "first" } })
  })
})
