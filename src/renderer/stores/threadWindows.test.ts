import { beforeEach, expect, test } from "@effect/vitest"
import { vi } from "vitest"
import { reloadThreadArtifact, useArtifacts } from "./artifacts.ts"
import { emptyDraft, flushDrafts, reloadThreadDraft, useDrafts } from "./drafts.ts"
import { reloadThreadTabs, selectThreadTabs, usePanelTabs } from "./panelTabs.ts"
import { ownsThread, useThreadWindows } from "./threadWindows.ts"
import { reloadThreadSidePanelView, selectSidePanelView, useUi } from "./ui.ts"

const values = vi.hoisted(() => {
  const stored = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  }
  vi.stubGlobal("localStorage", localStorage)
  vi.stubGlobal("window", { localStorage, addEventListener: () => {} })
  return stored
})

const DRAFTS = "hinacode.drafts"
const TABS = "hinacode.panelTabs"

const storedDrafts = () =>
  (JSON.parse(values.get(DRAFTS) ?? "{}") as { state?: { byThreadId?: Record<string, { text: string }> } }).state
    ?.byThreadId ?? {}

const typedInThreadWindow = (threadId: string, text: string) =>
  values.set(
    DRAFTS,
    JSON.stringify({ state: { byThreadId: { ...storedDrafts(), [threadId]: { ...emptyDraft, text } } }, version: 0 }),
  )

beforeEach(() => {
  values.clear()
  useThreadWindows.getState().replace([])
  useDrafts.setState({ byThreadId: {} })
  usePanelTabs.setState({ threads: {} })
  useUi.setState({ sidePanelViews: {} })
  useArtifacts.setState({ selected: {} })
})

test("the main window owns every thread that has no window of its own", () => {
  useThreadWindows.getState().replace(["a"])
  expect(ownsThread("a")).toBe(false)
  expect(ownsThread("b")).toBe(true)
})

test("the main window saves its drafts without overwriting the one typed in a thread window", () => {
  useDrafts.getState().setText("a", "typed before the pop out")
  useThreadWindows.getState().replace(["a"])
  typedInThreadWindow("a", "typed in the thread window")

  useDrafts.getState().setText("b", "typed in the main window")
  flushDrafts()

  expect(storedDrafts()["a"]?.text).toBe("typed in the thread window")
  expect(storedDrafts()["b"]?.text).toBe("typed in the main window")
})

test("a thread coming back to the main window brings its draft, tabs and side panel along", () => {
  useDrafts.getState().setText("a", "typed before the pop out")
  useUi.setState({ sidePanelViews: { a: "details" } })
  useThreadWindows.getState().replace(["a"])
  typedInThreadWindow("a", "typed in the thread window")
  const tab = { kind: "pull-request", id: "pr:1", mode: "kept", url: "https://github.com/o/r/pull/1" }
  values.set(TABS, JSON.stringify({ state: { threads: { a: { tabs: [tab], selected: {}, closed: [] } } }, version: 1 }))
  values.set("hinacode.sidePanelViews", JSON.stringify({ state: { sidePanelViews: { a: "artifacts" } }, version: 0 }))
  values.set("hinacode.selectedArtifacts", JSON.stringify({ state: { selected: { a: "release-notes" } }, version: 0 }))

  for (const threadId of useThreadWindows.getState().replace([])) {
    reloadThreadDraft(threadId)
    reloadThreadTabs(threadId)
    reloadThreadSidePanelView(threadId)
    reloadThreadArtifact(threadId)
  }

  expect(useDrafts.getState().byThreadId["a"]?.text).toBe("typed in the thread window")
  expect(selectThreadTabs("a")(usePanelTabs.getState()).tabs.map(({ id }) => id)).toStrictEqual(["pr:1"])
  expect(selectSidePanelView("a")(useUi.getState())).toBe("artifacts")
  expect(useArtifacts.getState().selected["a"]).toBe("release-notes")
})
