import { afterEach, expect, test, vi } from "vitest"
import { render } from "vitest-browser-react"
import "../index.css"
import { ShimmerText } from "../components/ShimmerText.tsx"
import { BEAT_MS, REST_AFTER_MS, restMotionWhileAway } from "./restMotion.ts"

let stop = () => {}

afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const lookAway = (away: boolean) => {
  vi.spyOn(document, "hasFocus").mockReturnValue(!away)
  window.dispatchEvent(new FocusEvent(away ? "blur" : "focus"))
}

const loop = (name: string) =>
  document.getAnimations().find((animation) => (animation as CSSAnimation).animationName === name)!

test("status loops tick slowly while the window is away and pick up where they would have been", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  await render(
    <>
      <span className="animate-working-dot">.</span>
      <ShimmerText text="Thinking" />
    </>,
  )
  stop = restMotionWhileAway()
  const dot = loop("working-dot")
  await dot.ready
  const start = dot.startTime

  lookAway(true)
  vi.advanceTimersByTime(REST_AFTER_MS - 1)
  expect(dot.playState).toBe("running")

  vi.advanceTimersByTime(1)
  expect(dot.playState).toBe("paused")
  expect(loop("text-shimmer").currentTime).toBe(0)
  const before = Number(dot.currentTime)
  await vi.waitFor(() => expect(Number(document.timeline.currentTime) - Number(start)).toBeGreaterThan(before))
  vi.advanceTimersByTime(BEAT_MS)
  expect(dot.playState).toBe("paused")
  expect(Number(dot.currentTime)).toBeGreaterThan(before)

  lookAway(false)
  expect(dot.playState).toBe("running")
  expect(dot.startTime).toBe(start)
  expect(loop("text-shimmer").startTime).toBe(0)
})

test("focus moving into an embedded page keeps loops running", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  await render(<span className="animate-working-dot">.</span>)
  stop = restMotionWhileAway()
  vi.spyOn(document, "hasFocus").mockReturnValue(true)
  window.dispatchEvent(new FocusEvent("blur"))
  vi.advanceTimersByTime(REST_AFTER_MS * 2)
  expect(loop("working-dot").playState).toBe("running")
})
