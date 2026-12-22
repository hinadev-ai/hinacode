export const REST_AFTER_MS = 20_000
export const BEAT_MS = 700

const isLoop = (animation: Animation) => animation.effect?.getTiming().iterations === Infinity
const isShimmer = (animation: Animation) =>
  animation instanceof CSSAnimation && animation.animationName.includes("shimmer")

export function restMotionWhileAway() {
  const starts = new Map<Animation, number>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const beat = () => {
    const now = Number(document.timeline.currentTime)
    const loops = new Set(document.getAnimations().filter(isLoop))
    for (const loop of starts.keys()) if (!loops.has(loop)) starts.delete(loop)
    for (const loop of loops) {
      if (!starts.has(loop)) {
        if (loop.playState !== "running") continue
        starts.set(loop, Number(loop.startTime ?? now))
        loop.pause()
      }
      loop.currentTime = isShimmer(loop) ? 0 : now - starts.get(loop)!
    }
    timer = setTimeout(beat, BEAT_MS)
  }

  const leave = () => {
    if (document.hasFocus()) return
    clearTimeout(timer)
    timer = setTimeout(beat, REST_AFTER_MS)
  }

  const comeBack = () => {
    clearTimeout(timer)
    for (const [loop, start] of starts) loop.startTime = start
    starts.clear()
  }

  window.addEventListener("blur", leave)
  window.addEventListener("focus", comeBack)
  return () => {
    comeBack()
    window.removeEventListener("blur", leave)
    window.removeEventListener("focus", comeBack)
  }
}
