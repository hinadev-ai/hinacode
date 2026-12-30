import { useSyncExternalStore } from "react"
import { SIDE_PANEL_BOUNDS } from "./panelSize.ts"

const MIN_MESSAGE_WIDTH = 200
const MIN_WIDTH_FOR_TWO_THREADS = 720
const COMPOSER_PADDING_REM = 2.75
const ACTIVITY_BAR_WIDTH_REM = 2.75

export const CONTENT_MIN_WIDTH = `calc(${MIN_MESSAGE_WIDTH}px + ${COMPOSER_PADDING_REM}rem + 3px)`

export type PanelLayout = "wide" | "sidebar" | "compact"

// oxlint-disable-next-line hinacode/no-layout-read-in-snapshot -- cached in panelLayout snapshot and refreshed only on resize/mutation
const mainWidth = () => document.querySelector("main")?.getBoundingClientRect().width ?? window.innerWidth

// oxlint-disable-next-line hinacode/no-layout-read-in-snapshot -- cached in panelLayout snapshot and refreshed only on resize/mutation
export const rootFontSize = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16

const panelSpace = (fontSize: number, main: number) =>
  main - MIN_MESSAGE_WIDTH - (COMPOSER_PADDING_REM + ACTIVITY_BAR_WIDTH_REM) * fontSize - 3

interface PanelSnapshot {
  readonly layout: PanelLayout
  readonly fitsBeside: boolean
}

const computeSnapshot = (): PanelSnapshot => {
  const fontSize = rootFontSize()
  const width = window.innerWidth / fontSize
  const main = mainWidth()
  const layout: PanelLayout =
    width >= 72 && panelSpace(fontSize, main) >= SIDE_PANEL_BOUNDS.min ? "wide" : width >= 48 ? "sidebar" : "compact"
  return { layout, fitsBeside: layout === "wide" && main >= MIN_WIDTH_FOR_TWO_THREADS }
}

let cachedSnapshot: PanelSnapshot | null = null
let observedMain: Element | null = null
let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null
const listeners = new Set<() => void>()

const ensureMainObserved = () => {
  if (resizeObserver === null) return
  const main = document.querySelector("main")
  if (main === observedMain) return
  if (observedMain !== null) resizeObserver.unobserve(observedMain)
  if (main !== null) resizeObserver.observe(main)
  observedMain = main
}

const refresh = () => {
  ensureMainObserved()
  const next = computeSnapshot()
  if (
    cachedSnapshot !== null &&
    next.layout === cachedSnapshot.layout &&
    next.fitsBeside === cachedSnapshot.fitsBeside
  ) {
    return
  }
  cachedSnapshot = next
  for (const listener of listeners) listener()
}

const startObserving = () => {
  cachedSnapshot = computeSnapshot()
  window.addEventListener("resize", refresh)
  mutationObserver = new MutationObserver(refresh)
  mutationObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] })
  resizeObserver = new ResizeObserver(refresh)
  resizeObserver.observe(document.documentElement)
  ensureMainObserved()
}

const stopObserving = () => {
  window.removeEventListener("resize", refresh)
  mutationObserver?.disconnect()
  mutationObserver = null
  resizeObserver?.disconnect()
  resizeObserver = null
  observedMain = null
  cachedSnapshot = null
}

export function getPanelLayout(): PanelLayout {
  return (cachedSnapshot ?? computeSnapshot()).layout
}

export const threadFitsBeside = () => (cachedSnapshot ?? computeSnapshot()).fitsBeside

export const subscribePanelLayout = (onChange: () => void) => {
  const wasEmpty = listeners.size === 0
  listeners.add(onChange)
  if (wasEmpty) startObserving()
  else ensureMainObserved()
  return () => {
    listeners.delete(onChange)
    if (listeners.size === 0) stopObserving()
  }
}

export const usePanelLayout = () => useSyncExternalStore(subscribePanelLayout, getPanelLayout)

export const useThreadFitsBeside = () => useSyncExternalStore(subscribePanelLayout, threadFitsBeside)
