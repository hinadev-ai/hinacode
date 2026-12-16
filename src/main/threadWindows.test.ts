import { expect, test } from "@effect/vitest"
import {
  type Bounds,
  parseSavedThreadWindows,
  reachableBounds,
  type SavedThreadWindow,
  threadWindows,
} from "./threadWindows.ts"

const PLACED: Bounds = { x: 1920, y: 40, width: 1000, height: 800 }
const DISPLAY: Bounds = { x: 0, y: 0, width: 1920, height: 1080 }

const fakeWindows = () => {
  const opened: Array<{ threadId: string; bounds: Bounds | null; close: () => void }> = []
  const focused: Array<string> = []
  const saves: Array<ReadonlyArray<SavedThreadWindow>> = []
  const announced: Array<ReadonlyArray<string>> = []
  const registry = threadWindows({
    open: (threadId, bounds) => {
      let onClosed = () => {}
      const window = {
        threadId,
        destroyed: false,
        isDestroyed: () => window.destroyed,
        getNormalBounds: () => bounds ?? DISPLAY,
        close: () => {
          window.destroyed = true
          onClosed()
        },
        on: (_event: "closed", listener: () => void) => (onClosed = listener),
      }
      opened.push({ threadId, bounds, close: window.close })
      return window
    },
    focus: (window) => focused.push(window.threadId),
    save: (windows) => saves.push(windows),
    announce: (threadIds) => announced.push(threadIds),
  })
  return { registry, opened, focused, saves, announced }
}

test("opening a thread again brings its window forward", () => {
  const { registry, opened, focused } = fakeWindows()
  registry.open("a")
  registry.open("a")
  expect(opened.map(({ threadId }) => threadId)).toStrictEqual(["a"])
  expect(focused).toStrictEqual(["a"])
})

test("every window change is saved and announced to the other windows", () => {
  const { registry, saves, announced } = fakeWindows()
  registry.open("a")
  registry.open("b")
  registry.close("a")
  expect(announced).toStrictEqual([["a"], ["a", "b"], ["b"]])
  expect(saves.at(-1)).toStrictEqual([{ threadId: "b", bounds: DISPLAY }])
  expect(registry.threadIds()).toStrictEqual(["b"])
})

test("a closed window opens fresh the next time", () => {
  const { registry, opened } = fakeWindows()
  registry.open("a")
  opened[0]?.close()
  registry.open("a")
  expect(opened).toHaveLength(2)
})

test("windows still open at quit stay saved for the next launch", () => {
  const { registry, opened, saves, announced } = fakeWindows()
  registry.open("a")
  registry.open("b")
  registry.quit()
  const atQuit = saves.at(-1)
  for (const window of opened) window.close()
  expect(saves.at(-1)).toBe(atQuit)
  expect(atQuit?.map(({ threadId }) => threadId)).toStrictEqual(["a", "b"])
  expect(announced).toHaveLength(2)
})

test("restoring reopens each saved window where it was", () => {
  const { registry, opened } = fakeWindows()
  registry.restore([
    { threadId: "a", bounds: PLACED },
    { threadId: "b", bounds: null },
  ])
  expect(opened.map(({ threadId, bounds }) => [threadId, bounds])).toStrictEqual([
    ["a", PLACED],
    ["b", null],
  ])
})

test("saved bounds are kept only while a display still shows the window", () => {
  expect(reachableBounds(PLACED, [DISPLAY, { x: 1920, y: 0, width: 2560, height: 1440 }])).toBe(PLACED)
  expect(reachableBounds(PLACED, [DISPLAY])).toBeNull()
  expect(reachableBounds({ x: 1900, y: 40, width: 1000, height: 800 }, [DISPLAY])).toBeNull()
  expect(reachableBounds(null, [DISPLAY])).toBeNull()
})

test("a missing or damaged save restores nothing", () => {
  expect(parseSavedThreadWindows(JSON.stringify([{ threadId: "a", bounds: PLACED }]))).toStrictEqual([
    { threadId: "a", bounds: PLACED },
  ])
  expect(parseSavedThreadWindows("")).toStrictEqual([])
  expect(parseSavedThreadWindows('[{"threadId":1}]')).toStrictEqual([])
})
