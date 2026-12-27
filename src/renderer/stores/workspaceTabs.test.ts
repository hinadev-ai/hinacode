import { describe, expect, test } from "@effect/vitest"
import { vi } from "vitest"
import {
  activateTab,
  adjacentTab,
  CLOSED_KEPT,
  closeAllTabs,
  closeOtherTabs,
  closeSplitTab,
  closeTab,
  closeTabsToRight,
  EMPTY_WORKSPACE_TABS,
  homeTab,
  normalizeWorkspaceTabs,
  openSplitTab,
  openTab,
  projectsTab,
  pullRequestsTab,
  removeThreadTab,
  reopenTab,
  reorderTabs,
  swapSplitTab,
  tabAtIndex,
  tabForLocation,
  threadTab,
  threadTabId,
  togglePinTab,
  useWorkspaceTabs,
  type WorkspaceTab,
  type WorkspaceTabsData,
} from "./workspaceTabs.ts"

vi.hoisted(() => {
  const values = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  })
})

const openAll = (...tabs: ReadonlyArray<WorkspaceTab>) =>
  tabs.reduce<WorkspaceTabsData>((state, tab) => openTab(state, tab), EMPTY_WORKSPACE_TABS)

const idsOf = (state: WorkspaceTabsData) => state.tabs.map((tab) => `${tab.id}${tab.pinned ? "*" : ""}`)

describe("openTab", () => {
  test("inserts unpinned tabs at the end and activates by default", () => {
    const state = openAll(threadTab("a"), threadTab("b"), pullRequestsTab())
    expect(idsOf(state)).toStrictEqual(["thread:a", "thread:b", "pull-requests"])
    expect(state.activeId).toBe("pull-requests")
  })

  test("activates an existing tab without duplicating or unpinning it", () => {
    const state = openAll(threadTab("a", true), threadTab("b"), threadTab("a"))
    expect(idsOf(state)).toStrictEqual(["thread:a*", "thread:b"])
    expect(state.activeId).toBe("thread:a")
  })

  test("inserts pinned tabs at the end of the pinned partition", () => {
    const state = openAll(threadTab("a", true), threadTab("b"), threadTab("c", true))
    expect(idsOf(state)).toStrictEqual(["thread:a*", "thread:c*", "thread:b"])
    expect(state.activeId).toBe("thread:c")
  })

  test("background adds the tab without changing activeId", () => {
    const initial = openAll(threadTab("a"))
    const next = openTab(initial, threadTab("b"), "background")
    expect(idsOf(next)).toStrictEqual(["thread:a", "thread:b"])
    expect(next.activeId).toBe("thread:a")
    expect(openTab(next, threadTab("b"), "background")).toBe(next)
  })
})

describe("openTab with navigate intent", () => {
  test("replaces the active unpinned thread tab in place", () => {
    const initial = activateTab(openAll(threadTab("a"), threadTab("b"), threadTab("c")), "thread:b")
    const next = openTab(initial, threadTab("d"), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:a", "thread:d", "thread:c"])
    expect(next.activeId).toBe("thread:d")
    expect(next.closed).toStrictEqual([])
  })

  test("focuses an open tab instead of replacing", () => {
    const initial = openAll(threadTab("a"), threadTab("b"))
    const next = openTab(initial, threadTab("a"), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:a", "thread:b"])
    expect(next.activeId).toBe("thread:a")
  })

  test("keeps a pinned active tab and adds the thread after it", () => {
    const next = openTab(openAll(threadTab("a", true)), threadTab("b"), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:a*", "thread:b"])
    expect(next.activeId).toBe("thread:b")
  })

  test("adds a thread when home or pull requests is active", () => {
    expect(idsOf(openTab(openAll(homeTab()), threadTab("a"), "navigate"))).toStrictEqual(["home", "thread:a"])
    expect(idsOf(openTab(openAll(pullRequestsTab()), threadTab("a"), "navigate"))).toStrictEqual([
      "pull-requests",
      "thread:a",
    ])
  })

  test("adds non-thread tabs instead of replacing a thread", () => {
    const next = openTab(openAll(threadTab("a")), pullRequestsTab(), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:a", "pull-requests"])
    expect(next.activeId).toBe("pull-requests")
  })

  test("keeps the split thread when another tab is replaced", () => {
    const split = openSplitTab(openAll(threadTab("a")), "s")
    const next = openTab(split, threadTab("b"), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:b", "thread:s"])
    expect(next.splitThreadId).toBe("s")
  })

  test("removes the visited thread from the closed history", () => {
    const initial = { ...openAll(threadTab("a")), closed: [threadTab("b"), threadTab("c")] }
    const next = openTab(initial, threadTab("b"), "navigate")
    expect(idsOf(next)).toStrictEqual(["thread:b"])
    expect(next.closed.map((tab) => tab.id)).toStrictEqual(["thread:c"])
  })
})

describe("activateTab", () => {
  test("switches activeId to an existing tab and ignores unknown ids", () => {
    const state = openAll(threadTab("a"), threadTab("b"))
    expect(activateTab(state, "thread:a").activeId).toBe("thread:a")
    expect(activateTab(state, "thread:missing")).toBe(state)
  })
})

describe("closeTab", () => {
  const abc = openAll(threadTab("a"), threadTab("b"), threadTab("c"))

  test("closing the active tab selects the right neighbor first", () => {
    const { state, next } = closeTab(activateTab(abc, "thread:b"), "thread:b")
    expect(idsOf(state)).toStrictEqual(["thread:a", "thread:c"])
    expect(next?.id).toBe("thread:c")
    expect(state.activeId).toBe("thread:c")
  })

  test("closing the last active tab falls back to the left neighbor", () => {
    const { state, next } = closeTab(abc, "thread:c")
    expect(idsOf(state)).toStrictEqual(["thread:a", "thread:b"])
    expect(next?.id).toBe("thread:b")
  })

  test("closing the sole tab returns null", () => {
    const { state, next } = closeTab(openAll(threadTab("a")), "thread:a")
    expect(state.tabs).toStrictEqual([])
    expect(state.activeId).toBeNull()
    expect(next).toBeNull()
  })

  test("closing an inactive tab preserves the active tab", () => {
    const { state, next } = closeTab(abc, "thread:a")
    expect(idsOf(state)).toStrictEqual(["thread:b", "thread:c"])
    expect(state.activeId).toBe("thread:c")
    expect(next?.id).toBe("thread:c")
  })

  test("explicitly closing a pinned tab closes it", () => {
    const pinned = openAll(threadTab("a", true), threadTab("b"))
    const { state } = closeTab(pinned, "thread:a")
    expect(idsOf(state)).toStrictEqual(["thread:b"])
  })

  test("caps the closed history stack at CLOSED_KEPT", () => {
    let state = EMPTY_WORKSPACE_TABS
    for (let i = 0; i < CLOSED_KEPT + 5; i++) {
      state = openTab(state, threadTab(`t-${i}`))
      state = closeTab(state, `thread:t-${i}`).state
    }
    expect(state.closed).toHaveLength(CLOSED_KEPT)
    expect(state.closed[0]?.id).toBe("thread:t-5")
    expect(state.closed.at(-1)?.id).toBe(`thread:t-${CLOSED_KEPT + 4}`)
  })
})

describe("bulk close actions", () => {
  test("closeOtherTabs keeps target and all pinned tabs", () => {
    const initial = openAll(threadTab("p", true), threadTab("a"), threadTab("b"), threadTab("c"))
    const { state, next } = closeOtherTabs(initial, "thread:b")
    expect(idsOf(state)).toStrictEqual(["thread:p*", "thread:b"])
    expect(next?.id).toBe("thread:b")
    expect(state.activeId).toBe("thread:b")
    expect(state.closed.map((tab) => tab.id)).toStrictEqual(["thread:a", "thread:c"])
  })

  test("closeTabsToRight keeps pinned tabs and tabs up to target", () => {
    const initial = openAll(threadTab("p", true), threadTab("a"), threadTab("b"), threadTab("c"))
    const { state, next } = closeTabsToRight(initial, "thread:a")
    expect(idsOf(state)).toStrictEqual(["thread:p*", "thread:a"])
    expect(next?.id).toBe("thread:a")
    expect(state.activeId).toBe("thread:a")
  })

  test("closeAllTabs keeps pinned tabs and returns null when none are pinned", () => {
    const withPinned = openAll(threadTab("p", true), threadTab("a"), threadTab("b"))
    const first = closeAllTabs(withPinned)
    expect(idsOf(first.state)).toStrictEqual(["thread:p*"])
    expect(first.next?.id).toBe("thread:p")

    const unpinned = openAll(threadTab("a"), threadTab("b"))
    const second = closeAllTabs(unpinned)
    expect(second.state.tabs).toStrictEqual([])
    expect(second.next).toBeNull()
  })
})

describe("reopenTab", () => {
  test("reopens closed tabs in LIFO order and activates them", () => {
    let state = openAll(threadTab("a"), threadTab("b"), threadTab("c"))
    state = closeTab(state, "thread:b").state
    state = closeTab(state, "thread:c").state

    const first = reopenTab(state)
    expect(first.reopened?.id).toBe("thread:c")
    expect(first.state.activeId).toBe("thread:c")

    const second = reopenTab(first.state)
    expect(second.reopened?.id).toBe("thread:b")
    expect(second.state.activeId).toBe("thread:b")

    const third = reopenTab(second.state)
    expect(third.reopened).toBeNull()
  })
})

describe("togglePinTab and reorderTabs", () => {
  test("keeps pinned tabs before unpinned tabs when toggling pin", () => {
    const initial = openAll(threadTab("a"), threadTab("b"), threadTab("c"))
    const pinnedC = togglePinTab(initial, "thread:c")
    expect(idsOf(pinnedC)).toStrictEqual(["thread:c*", "thread:a", "thread:b"])

    const pinnedB = togglePinTab(pinnedC, "thread:b")
    expect(idsOf(pinnedB)).toStrictEqual(["thread:c*", "thread:b*", "thread:a"])

    const unpinnedC = togglePinTab(pinnedB, "thread:c")
    expect(idsOf(unpinnedC)).toStrictEqual(["thread:b*", "thread:c", "thread:a"])
  })

  test("reorders tabs within the same partition and rejects cross-partition moves", () => {
    const initial = openAll(threadTab("p1", true), threadTab("p2", true), threadTab("u1"), threadTab("u2"))
    expect(idsOf(reorderTabs(initial, "thread:p1", "thread:p2"))).toStrictEqual([
      "thread:p2*",
      "thread:p1*",
      "thread:u1",
      "thread:u2",
    ])
    expect(idsOf(reorderTabs(initial, "thread:u2", "thread:u1"))).toStrictEqual([
      "thread:p1*",
      "thread:p2*",
      "thread:u2",
      "thread:u1",
    ])
    expect(reorderTabs(initial, "thread:p1", "thread:u1")).toBe(initial)
  })
})

describe("removeThreadTab", () => {
  test("removes open tab and purges from closed stack", () => {
    let state = openAll(threadTab("a"), threadTab("b"), threadTab("c"))
    state = closeTab(state, "thread:a").state

    const removedClosed = removeThreadTab(state, "a")
    expect(removedClosed.state.closed).toStrictEqual([])
    expect(removedClosed.wasActive).toBe(false)
    expect(removedClosed.next).toBeNull()

    const removedActive = removeThreadTab(removedClosed.state, "c")
    expect(idsOf(removedActive.state)).toStrictEqual(["thread:b"])
    expect(removedActive.wasActive).toBe(true)
    expect(removedActive.next?.id).toBe("thread:b")
  })
})

describe("adjacentTab and tabAtIndex", () => {
  test("adjacentTab wraps around in both directions", () => {
    const state = openAll(threadTab("a"), threadTab("b"), threadTab("c"))
    expect(adjacentTab(state, 1)?.id).toBe("thread:a")
    expect(adjacentTab(activateTab(state, "thread:a"), -1)?.id).toBe("thread:c")
    expect(adjacentTab(EMPTY_WORKSPACE_TABS, 1)).toBeNull()
  })

  test("tabAtIndex resolves 0-based index and jumps slot 8 to last tab when 9 or more tabs exist", () => {
    const few = openAll(threadTab("a"), threadTab("b"))
    expect(tabAtIndex(few, 0)?.id).toBe("thread:a")
    expect(tabAtIndex(few, 1)?.id).toBe("thread:b")
    expect(tabAtIndex(few, 5)).toBeNull()

    const many = openAll(...Array.from({ length: 11 }, (_, i) => threadTab(`t-${i}`)))
    expect(tabAtIndex(many, 0)?.id).toBe("thread:t-0")
    expect(tabAtIndex(many, 7)?.id).toBe("thread:t-7")
    expect(tabAtIndex(many, 8)?.id).toBe("thread:t-10")
  })
})

describe("tabForLocation", () => {
  test("maps workspace routes and ignores settings", () => {
    expect(tabForLocation("/")).toStrictEqual(homeTab())
    expect(tabForLocation("/pull-requests")).toStrictEqual(pullRequestsTab())
    expect(tabForLocation("/projects")).toStrictEqual(projectsTab())
    expect(tabForLocation("/thread/abc-123")).toStrictEqual(threadTab("abc-123"))
    expect(tabForLocation("/thread/a%20b")).toStrictEqual(threadTab("a b"))
    expect(tabForLocation("/settings")).toBeNull()
    expect(tabForLocation("/unknown")).toBeNull()
  })
})

describe("normalizeWorkspaceTabs", () => {
  test("drops invalid entries, deduplicates, sorts pinned first, and validates activeId", () => {
    const raw = {
      tabs: [
        threadTab("a"),
        { kind: "thread", id: "wrong", threadId: "b", pinned: true },
        { kind: "broken" },
        threadTab("a"),
        pullRequestsTab(),
        projectsTab(),
      ],
      activeId: "missing",
      closed: [threadTab("z"), threadTab("a"), "junk"],
      splitThreadId: "a",
    }
    const normalized = normalizeWorkspaceTabs(raw)
    expect(idsOf(normalized)).toStrictEqual(["thread:b*", "thread:a", "pull-requests", "projects"])
    expect(normalized.activeId).toBe(threadTabId("b"))
    expect(normalized.closed.map((tab) => tab.id)).toStrictEqual(["thread:z"])
    expect(normalized.splitThreadId).toBe("a")
  })

  test("drops splitThreadId when it is not an open thread tab", () => {
    const normalized = normalizeWorkspaceTabs({
      tabs: [threadTab("a")],
      activeId: "thread:a",
      closed: [],
      splitThreadId: "missing",
    })
    expect(normalized.splitThreadId).toBeNull()
  })

  test("returns empty state for non-objects", () => {
    expect(normalizeWorkspaceTabs(null)).toStrictEqual(EMPTY_WORKSPACE_TABS)
    expect(normalizeWorkspaceTabs("bad")).toStrictEqual(EMPTY_WORKSPACE_TABS)
  })
})

describe("split pane actions", () => {
  test("openSplitTab opens split and ensures tab exists without stealing active focus", () => {
    const initial = openAll(threadTab("a"))
    const split = openSplitTab(initial, "b")
    expect(split.splitThreadId).toBe("b")
    expect(split.activeId).toBe("thread:a")
    expect(idsOf(split)).toStrictEqual(["thread:a", "thread:b"])
  })

  test("closeSplitTab clears splitThreadId", () => {
    const split = openSplitTab(openAll(threadTab("a")), "b")
    expect(closeSplitTab(split).splitThreadId).toBeNull()
    expect(closeSplitTab(EMPTY_WORKSPACE_TABS)).toBe(EMPTY_WORKSPACE_TABS)
  })

  test("swapSplitTab swaps primary and split thread ids and returns the new primary thread id", () => {
    const initial = openSplitTab(openAll(threadTab("a"), threadTab("b")), "b")
    const swapped = swapSplitTab(activateTab(initial, "thread:a"), "a")
    expect(swapped.nextThreadId).toBe("b")
    expect(swapped.state.splitThreadId).toBe("a")
    expect(swapped.state.activeId).toBe("thread:b")
  })

  test("closing or removing the split thread clears splitThreadId automatically", () => {
    const split = openSplitTab(openAll(threadTab("a"), threadTab("b")), "b")
    expect(closeTab(split, "thread:b").state.splitThreadId).toBeNull()
    expect(closeOtherTabs(split, "thread:a").state.splitThreadId).toBeNull()
    expect(closeAllTabs(split).state.splitThreadId).toBeNull()
    expect(removeThreadTab(split, "b").state.splitThreadId).toBeNull()
    expect(closeTab(split, "thread:a").state.splitThreadId).toBe("b")
  })
})

describe("useWorkspaceTabs store", () => {
  test("wires actions end to end", () => {
    useWorkspaceTabs.setState(EMPTY_WORKSPACE_TABS)
    useWorkspaceTabs.getState().open(homeTab())
    useWorkspaceTabs.getState().open(threadTab("t1"))
    useWorkspaceTabs.getState().togglePin("thread:t1")
    expect(useWorkspaceTabs.getState().tabs.map((tab) => tab.id)).toStrictEqual(["thread:t1", "home"])

    useWorkspaceTabs.getState().openSplit("t2")
    expect(useWorkspaceTabs.getState().splitThreadId).toBe("t2")
    expect(useWorkspaceTabs.getState().activeId).toBe("thread:t1")
    const swappedTo = useWorkspaceTabs.getState().swapSplit("t1")
    expect(swappedTo).toBe("t2")
    expect(useWorkspaceTabs.getState().splitThreadId).toBe("t1")
    useWorkspaceTabs.getState().closeSplit()
    expect(useWorkspaceTabs.getState().splitThreadId).toBeNull()

    const next = useWorkspaceTabs.getState().close("thread:t1")
    expect(next?.id).toBe("thread:t2")
    const reopened = useWorkspaceTabs.getState().reopen()
    expect(reopened?.id).toBe("thread:t1")
  })
})
