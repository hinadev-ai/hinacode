import { describe, expect, test } from "vitest"
import { render } from "vitest-browser-react"
import "../index.css"
import { observeSharedVisibleAnimation, observeVisibleAnimation } from "./visibleAnimation.ts"

const nextFrames = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

describe("observeVisibleAnimation", () => {
  test("runs while visible, pauses when scrolled offscreen, and pauses when document is hidden", async () => {
    const screen = await render(
      <div style={{ height: "120px", overflow: "auto" }} id="scroller">
        <div id="target" ref={observeVisibleAnimation} className="animate-working-dot" style={{ height: "20px" }} />
        <div style={{ height: "2000px" }} />
      </div>,
    )

    const target = document.getElementById("target")!
    await nextFrames()
    expect(target.style.getPropertyValue("--visible-animation-state")).toBe("running")

    const scroller = document.getElementById("scroller")!
    scroller.scrollTop = 1800
    await expect.poll(() => target.style.getPropertyValue("--visible-animation-state")).toBe("paused")

    scroller.scrollTop = 0
    await expect.poll(() => target.style.getPropertyValue("--visible-animation-state")).toBe("running")

    Object.defineProperty(document, "hidden", { value: true, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(target.style.getPropertyValue("--visible-animation-state")).toBe("paused")

    Object.defineProperty(document, "hidden", { value: false, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(target.style.getPropertyValue("--visible-animation-state")).toBe("running")

    await screen.unmount()
  })

  test("re-syncs shared clock animations to startTime 0 when resuming from pause", async () => {
    const screen = await render(
      <p id="shimmer" ref={observeSharedVisibleAnimation} data-text="Working" className="text-shimmer">
        Working
      </p>,
    )

    const shimmer = document.getElementById("shimmer")!
    await nextFrames()

    Object.defineProperty(document, "hidden", { value: true, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(shimmer.style.getPropertyValue("--visible-animation-state")).toBe("paused")

    Object.defineProperty(document, "hidden", { value: false, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
    expect(shimmer.style.getPropertyValue("--visible-animation-state")).toBe("running")
    for (const animation of shimmer.getAnimations({ subtree: true })) {
      expect(animation.startTime).toBe(0)
    }

    await screen.unmount()
  })
})
