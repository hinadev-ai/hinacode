import { onSharedClock } from "./sharedClock.ts"

const observed = new Map<Element, boolean>()
const sharedElements = new WeakSet<Element>()
const runningState = new WeakMap<Element, boolean>()

let observer: IntersectionObserver | null = null
let reducedMotionQuery: MediaQueryList | null = null
let globalListenersAttached = false

const isReducedMotion = () => reducedMotionQuery?.matches ?? false
const isDocumentHidden = () => typeof document !== "undefined" && document.hidden

const applyState = (element: Element, visible: boolean) => {
  const running = visible && !isDocumentHidden() && !isReducedMotion()
  const wasRunning = runningState.get(element)
  runningState.set(element, running)
  if (element instanceof HTMLElement || element instanceof SVGElement) {
    element.style.setProperty("--visible-animation-state", running ? "running" : "paused")
  }
  if (running && wasRunning === false && sharedElements.has(element)) {
    onSharedClock(element)
  }
}

const syncAll = () => {
  for (const [element, visible] of observed) {
    applyState(element, visible)
  }
}

const ensureObservers = () => {
  if (!globalListenersAttached && typeof document !== "undefined") {
    globalListenersAttached = true
    document.addEventListener("visibilitychange", syncAll)
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)")
      reducedMotionQuery.addEventListener("change", syncAll)
    }
  }
  if (observer === null && typeof IntersectionObserver !== "undefined") {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!observed.has(entry.target)) continue
          observed.set(entry.target, entry.isIntersecting)
          applyState(entry.target, entry.isIntersecting)
        }
      },
      { threshold: 0 },
    )
  }
}

const cleanupIfEmpty = () => {
  if (observed.size > 0) return
  if (observer !== null) {
    observer.disconnect()
    observer = null
  }
  if (globalListenersAttached && typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", syncAll)
    reducedMotionQuery?.removeEventListener("change", syncAll)
    reducedMotionQuery = null
    globalListenersAttached = false
  }
}

export const observeVisibleAnimation = (element: Element | null): (() => void) | void => {
  if (element === null) return
  ensureObservers()
  observed.set(element, true)
  applyState(element, true)
  observer?.observe(element)
  return () => {
    observed.delete(element)
    runningState.delete(element)
    observer?.unobserve(element)
    cleanupIfEmpty()
  }
}

export const observeSharedVisibleAnimation = (element: Element | null): (() => void) | void => {
  if (element === null) return
  sharedElements.add(element)
  onSharedClock(element)
  const stop = observeVisibleAnimation(element)
  return () => {
    sharedElements.delete(element)
    stop?.()
  }
}
