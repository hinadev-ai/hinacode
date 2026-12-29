export const scrollSidewaysOnWheel = (list: HTMLElement | null) => {
  if (!list) return
  const scroll = (event: WheelEvent) => {
    if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
    if (list.scrollWidth <= list.clientWidth) return
    event.preventDefault()
    list.scrollLeft += event.deltaY
  }
  list.addEventListener("wheel", scroll, { passive: false })
  return () => list.removeEventListener("wheel", scroll)
}
