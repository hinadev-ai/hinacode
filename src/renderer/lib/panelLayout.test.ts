import { afterEach, describe, expect, test, vi } from "vitest"
import { getPanelLayout, subscribePanelLayout } from "./panelLayout.ts"

describe("panelLayout", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test("shares one observer set across subscribers, caches reads, and emits only on layout change", () => {
    let windowWidth = 1400
    let mainWidth = 1100
    let fontSize = 16
    const resizeListeners = new Set<() => void>()
    let mutationInstances = 0
    let resizeObserverInstances = 0
    let mutationDisconnected = 0
    let resizeDisconnected = 0
    const resizeCallbacks: Array<() => void> = []

    const getComputedStyleSpy = vi.fn(() => ({ fontSize: `${fontSize}px` }))
    const getBoundingClientRectSpy = vi.fn(() => ({ width: mainWidth }))
    const mainElement = { getBoundingClientRect: getBoundingClientRectSpy }
    const docElement = {}

    class FakeMutationObserver {
      constructor(_cb: () => void) {
        mutationInstances++
      }
      observe() {}
      disconnect() {
        mutationDisconnected++
      }
    }

    class FakeResizeObserver {
      constructor(cb: () => void) {
        resizeObserverInstances++
        resizeCallbacks.push(cb)
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeDisconnected++
      }
    }

    vi.stubGlobal("window", {
      get innerWidth() {
        return windowWidth
      },
      addEventListener: (_event: string, fn: () => void) => resizeListeners.add(fn),
      removeEventListener: (_event: string, fn: () => void) => resizeListeners.delete(fn),
    })
    vi.stubGlobal("document", {
      documentElement: docElement,
      querySelector: (selector: string) => (selector === "main" ? mainElement : null),
    })
    vi.stubGlobal("getComputedStyle", getComputedStyleSpy)
    vi.stubGlobal("MutationObserver", FakeMutationObserver)
    vi.stubGlobal("ResizeObserver", FakeResizeObserver)

    const listenerA = vi.fn()
    const listenerB = vi.fn()
    const unsubA = subscribePanelLayout(listenerA)
    const unsubB = subscribePanelLayout(listenerB)

    expect(resizeListeners.size).toBe(1)
    expect(mutationInstances).toBe(1)
    expect(resizeObserverInstances).toBe(1)
    expect(getComputedStyleSpy).toHaveBeenCalledTimes(1)
    expect(getBoundingClientRectSpy).toHaveBeenCalledTimes(1)

    expect(getPanelLayout()).toBe("wide")
    expect(getPanelLayout()).toBe("wide")
    expect(getPanelLayout()).toBe("wide")
    expect(getComputedStyleSpy).toHaveBeenCalledTimes(1)
    expect(getBoundingClientRectSpy).toHaveBeenCalledTimes(1)

    windowWidth = 1350
    for (const fn of resizeListeners) fn()
    expect(listenerA).not.toHaveBeenCalled()
    expect(listenerB).not.toHaveBeenCalled()

    windowWidth = 600
    for (const cb of resizeCallbacks) cb()
    expect(getPanelLayout()).toBe("compact")
    expect(listenerA).toHaveBeenCalledTimes(1)
    expect(listenerB).toHaveBeenCalledTimes(1)

    fontSize = 10
    windowWidth = 500
    for (const fn of resizeListeners) fn()
    expect(getPanelLayout()).toBe("sidebar")
    expect(listenerA).toHaveBeenCalledTimes(2)
    expect(listenerB).toHaveBeenCalledTimes(2)

    unsubA()
    expect(resizeListeners.size).toBe(1)
    expect(mutationDisconnected).toBe(0)
    expect(resizeDisconnected).toBe(0)

    unsubB()
    expect(resizeListeners.size).toBe(0)
    expect(mutationDisconnected).toBe(1)
    expect(resizeDisconnected).toBe(1)
  })
})
