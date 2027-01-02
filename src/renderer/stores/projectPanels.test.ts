import { beforeEach, describe, expect, test, vi } from "vitest"

vi.hoisted(() => {
  const stored = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  vi.stubGlobal("window", { location: { search: "" }, localStorage: globalThis.localStorage })
})

const panelLayout = vi.hoisted(() => ({ current: "wide" }))
vi.mock("../lib/panelLayout.ts", () => ({ getPanelLayout: () => panelLayout.current }))

const {
  activeThreadId,
  closeThreadView,
  EMPTY_PROJECT_PANEL,
  hostOf,
  isCovered,
  normalizePanels,
  openThread,
  selectProjectPanel,
  showsTranscript,
  showThreadView,
  takesPaneRequests,
  useProjectPanels,
} = await import("./projectPanels.ts")

const store = () => useProjectPanels.getState()

beforeEach(() => {
  panelLayout.current = "wide"
  useProjectPanels.setState({
    panels: {},
    hostId: null,
    focusedThreadId: null,
    visibleThreadIds: [],
    agent: null,
    floating: null,
    lastFloating: null,
  })
})

describe("tabs of the open thread", () => {
  const withChanges = showThreadView(openThread(EMPTY_PROJECT_PANEL, "a"), "changes")

  test("opening it again shows its conversation and keeps its tabs", () => {
    expect(openThread(withChanges, "a")).toMatchObject({ threadId: "a", threadView: null, threadViews: ["changes"] })
  })

  test("another thread starts without them", () => {
    expect(openThread(withChanges, "b")).toMatchObject({ threadId: "b", threadView: null, threadViews: [] })
  })

  test("closing the shown one shows the conversation, closing another changes nothing on screen", () => {
    const both = showThreadView(withChanges, "files")
    expect(closeThreadView(both, "files")).toMatchObject({ threadView: null, threadViews: ["changes"] })
    expect(closeThreadView(both, "changes")).toMatchObject({ threadView: "files", threadViews: ["files"] })
  })
})

describe("shortcuts", () => {
  test("go to the side that has the focus, and only there", () => {
    store().visit("project")
    store().openThread("project", "worker")
    expect([takesPaneRequests("project", store(), false), takesPaneRequests("worker", store(), false)]).toStrictEqual([
      false,
      true,
    ])
    store().focusPane(null)
    expect([takesPaneRequests("project", store(), false), takesPaneRequests("worker", store(), false)]).toStrictEqual([
      true,
      false,
    ])
  })

  test("reach every other thread as before", () => {
    expect(takesPaneRequests("plain", store(), false)).toBe(true)
  })

  test("a side that closes gives up the focus only when it still has it", () => {
    store().visit("project")
    store().openThread("project", "a")
    store().openThread("project", "b")
    store().leavePane("a")
    expect(store().focusedThreadId).toBe("b")
    store().leavePane("b")
    expect(store().focusedThreadId).toBeNull()
  })
})

test("a thread belongs to the panel only while its project is on screen", () => {
  const leave = store().visit("project")
  store().openThread("project", "worker")
  expect(hostOf("worker", store())).toBe("project")
  leave()
  expect(hostOf("worker", store())).toBeNull()
})

test("deleting a thread closes it in every project and forgets the deleted project", () => {
  store().openThread("one", "worker")
  store().openThread("two", "other")
  store().forget("worker")
  store().forget("two")
  expect(selectProjectPanel("one")(store()).threadId).toBeNull()
  expect(Object.keys(store().panels)).toStrictEqual(["one"])
})

test("a stored panel that does not decode is dropped", () => {
  const good = openThread(EMPTY_PROJECT_PANEL, "worker")
  expect(normalizePanels({ good, bad: { ...good, threadView: "nope" }, worse: null })).toStrictEqual({ good })
  expect(normalizePanels("junk")).toStrictEqual({})
})

describe("the floating artifact", () => {
  const float = () => {
    store().visit("project")
    store().openThread("project", "beside")
    store().float({ artifactId: "script", threadId: "film" })
  }

  test("takes shortcuts from the page under it, and gives them back", () => {
    float()
    expect(activeThreadId(store())).toBe("film")
    expect([takesPaneRequests("beside", store(), false), takesPaneRequests("film", store(), true)]).toStrictEqual([
      false,
      true,
    ])
    store().closeFloating()
    expect(activeThreadId(store())).toBe("beside")
    expect([takesPaneRequests("beside", store(), false), takesPaneRequests("film", store(), true)]).toStrictEqual([
      true,
      false,
    ])
  })

  test("hides every other thread from notifications, and shows them again", () => {
    const leave = store().showTranscript("beside")
    float()
    expect([isCovered("project", store()), isCovered("film", store())]).toStrictEqual([true, false])
    expect(showsTranscript("beside", store())).toBe(false)
    store().closeFloating()
    expect(showsTranscript("beside", store())).toBe(true)
    leave()
  })

  test("keeps its thread when the artifact changes, and follows a draft that gets a new id", () => {
    float()
    store().switchFloating("storyboard")
    store().replaceThread("film", "film-in-cloud")
    expect(store().floating).toStrictEqual({ artifactId: "storyboard", threadId: "film-in-cloud" })
  })

  test("closes when a thread opens beside the project or the page is left", () => {
    float()
    store().openThread("project", "film")
    expect(store().floating).toBeNull()
    const leave = store().visit("project")
    store().float({ artifactId: "script", threadId: "film" })
    leave()
    expect([store().floating, store().lastFloating]).toStrictEqual([null, null])
  })

  test("its thread counts as hidden until a narrow window shows it", () => {
    panelLayout.current = "compact"
    const leave = store().showTranscript("film")
    float()
    expect([isCovered("film", store()), showsTranscript("film", store())]).toStrictEqual([true, false])
    store().showFloatingThread(true)
    expect([isCovered("film", store()), showsTranscript("film", store())]).toStrictEqual([false, true])
    store().switchFloating("storyboard")
    expect(isCovered("film", store())).toBe(true)
    leave()
  })

  test("a wide window keeps the thread hidden or shown when the artifact changes", () => {
    float()
    store().showFloatingThread(false)
    store().switchFloating("storyboard")
    expect(store().floatingThreadShown).toBe(false)
    store().closeFloating()
    float()
    expect(store().floatingThreadShown).toBe(true)
  })

  test("a thread shown twice stays visible until both are gone", () => {
    const leaveSide = store().showTranscript("film")
    const leaveFloating = store().showTranscript("film")
    leaveFloating()
    expect(store().visibleThreadIds).toStrictEqual(["film"])
    leaveSide()
    expect(store().visibleThreadIds).toStrictEqual([])
  })
})
