import { createContext, type RefObject } from "react"

export const ComposerDock = createContext<RefObject<HTMLElement | null> | null>(null)

const scrollsItself = (element: Element, deltaY: number) => {
  const { overflowY, overscrollBehaviorY } = getComputedStyle(element)
  const room = element.scrollHeight - element.clientHeight
  if (room <= 0 || !/auto|scroll/.test(overflowY)) return false
  if (overscrollBehaviorY !== "auto") return true
  return deltaY < 0 ? element.scrollTop > 0 : element.scrollTop < room - 1
}

export const passesWheel = (event: WheelEvent, dock: Element) => {
  if (event.defaultPrevented || event.ctrlKey || event.deltaY === 0) return false
  let element = event.target instanceof Element ? event.target : null
  while (element !== null && dock.contains(element)) {
    if (scrollsItself(element, event.deltaY)) return false
    element = element.parentElement
  }
  return true
}
