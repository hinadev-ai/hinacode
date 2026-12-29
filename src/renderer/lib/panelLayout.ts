import { useSyncExternalStore } from "react"
import { SIDE_PANEL_BOUNDS } from "./panelSize.ts"

const MIN_MESSAGE_WIDTH = 200
const COMPOSER_PADDING_REM = 2.75
const ACTIVITY_BAR_WIDTH_REM = 2.75

export const CONTENT_MIN_WIDTH = `calc(${MIN_MESSAGE_WIDTH}px + ${COMPOSER_PADDING_REM}rem + 3px)`

export type PanelLayout = "wide" | "sidebar" | "compact"

const rootFontSize = () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
const panelSpace = (fontSize: number) =>
  (document.querySelector("main")?.getBoundingClientRect().width ?? window.innerWidth) -
  MIN_MESSAGE_WIDTH -
  (COMPOSER_PADDING_REM + ACTIVITY_BAR_WIDTH_REM) * fontSize -
  3

const computePanelLayout = (): PanelLayout => {
  const fontSize = rootFontSize()
  const width = window.innerWidth / fontSize
  if (width >= 72 && panelSpace(fontSize) >= SIDE_PANEL_BOUNDS.min) return "wide"
  if (width >= 48) return "sidebar"
  return "compact"
}

let cachedLayout: PanelLayout | null = null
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
  const next = computePanelLayout()
  if (next === cachedLayout) return
  cachedLayout = next
  for (const listener of listeners) listener()
}

const startObserving = () => {
  cachedLayout = computePanelLayout()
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
  cachedLayout = null
}

export function getPanelLayout(): PanelLayout {
  if (cachedLayout !== null) return cachedLayout
  return computePanelLayout()
}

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
